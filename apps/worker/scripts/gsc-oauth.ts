/**
 * GSC OAuth-флоу для локального стенда (EXT-02): consent → code → токены → .env.
 *
 *   pnpm --filter @seo/worker exec tsx scripts/gsc-oauth.ts           # первичный consent
 *   pnpm --filter @seo/worker exec tsx scripts/gsc-oauth.ts refresh   # обновить access_token
 *
 * В GCP у OAuth-клиента (Web) должен быть добавлен Authorized redirect URI, который
 * печатает скрипт (по умолчанию http://localhost:8484/callback). `access_type=offline`
 * + `prompt=consent` дают refresh_token, которым потом обновляется короткий
 * access_token (GSC-клиент в @seo/integrations отправляет Authorization: Bearer).
 * Секреты пишутся только в корневой .env (gitignore) и целиком не выводятся.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { exchangeGoogleRefreshToken } from "@seo/integrations";

loadRuntimeDotEnv(defaultDotEnvPaths());

const PORT = Number(process.env.GSC_OAUTH_PORT ?? 8484);
const REDIRECT_URI = `http://localhost:${PORT}/callback`;
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const WAIT_MS = 600_000;

const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID ?? "";
const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "";
if (!clientId || !clientSecret) {
  console.error("Нужны GOOGLE_OAUTH_CLIENT_ID и GOOGLE_OAUTH_CLIENT_SECRET в .env");
  process.exit(1);
}

interface Tokens {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}

function envFile(): string {
  return defaultDotEnvPaths().find((path) => existsSync(path)) ?? resolve(process.cwd(), "../../.env");
}

function upsertEnv(entries: Record<string, string>): string {
  const path = envFile();
  const lines = existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(entries)) {
    const at = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
  return path;
}

function mask(value: string | undefined): string {
  if (!value) return "(нет)";
  return value.length <= 12 ? "••••" : `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function minutes(expiresIn: number): number {
  return Math.max(1, Math.round(expiresIn / 60));
}

async function exchange(body: Record<string, string>): Promise<Tokens> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !json.access_token) {
    const detail = json.error ?? `HTTP ${response.status}`;
    throw new Error(`token exchange: ${detail} ${json.error_description ?? ""}`.trim());
  }
  return {
    accessToken: json.access_token,
    ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
    expiresIn: json.expires_in ?? 3600,
  };
}

function report(tokens: Tokens, path: string, keys: string[]): void {
  console.log(`записано в ${path}: ${keys.join(", ")}`);
  console.log(`access_token ${mask(tokens.accessToken)} — живёт ~${minutes(tokens.expiresIn)} мин`);
  console.log(`refresh_token ${mask(tokens.refreshToken)}`);
  if (!tokens.refreshToken) {
    console.log("refresh_token не выдан: Google даёт его только при prompt=consent");
  }
}

async function refresh(): Promise<void> {
  const refreshToken = process.env.GSC_REFRESH_TOKEN ?? "";
  if (!refreshToken) {
    console.error("GSC_REFRESH_TOKEN нет в .env — сначала выполните consent-режим");
    process.exit(1);
  }
  const outcome = await exchangeGoogleRefreshToken({ clientId, clientSecret, refreshToken });
  if (!outcome.ok) throw new Error(outcome.error);
  const path = upsertEnv({ GSC_ACCESS_TOKEN: outcome.accessToken });
  report(
    { accessToken: outcome.accessToken, expiresIn: outcome.expiresIn },
    path,
    ["GSC_ACCESS_TOKEN"],
  );
}

async function consent(): Promise<void> {
  const state = randomBytes(16).toString("hex");
  const authUrl = `${AUTH_ENDPOINT}?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString()}`;

  const code = await new Promise<string>((finish, fail) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", REDIRECT_URI);
      if (url.pathname !== "/callback") {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("не тот путь");
        return;
      }
      const reply = (status: number, body: string) => {
        response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
        response.end(body);
        server.close();
      };
      const denied = url.searchParams.get("error");
      if (denied) {
        reply(400, `Google отказал: ${denied}. Закройте вкладку и повторите.`);
        fail(new Error(`consent отклонён: ${denied}`));
        return;
      }
      const got = url.searchParams.get("code");
      if (!got || url.searchParams.get("state") !== state) {
        reply(400, "state не совпал. Закройте вкладку и повторите.");
        fail(new Error("state mismatch: возможно, запрос не из этого браузера"));
        return;
      }
      reply(200, "Готово. Закройте вкладку и вернитесь в терминал.");
      finish(got);
    });
    const timer = setTimeout(() => {
      server.close();
      fail(new Error(`consent не получен за ${Math.round(WAIT_MS / 60_000)} мин`));
    }, WAIT_MS);
    server.once("close", () => clearTimeout(timer));
    server.listen(PORT, "127.0.0.1", () => {
      console.log(`1. В GCP у OAuth-клиента должен быть redirect URI: ${REDIRECT_URI}`);
      console.log("2. Откройте ссылку и подтвердите доступ аккаунтом владельца property:\n");
      console.log(authUrl);
      console.log("\nжду колбэк на 127.0.0.1:" + PORT);
    });
    server.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      fail(
        error.code === "EADDRINUSE"
          ? new Error(`порт ${PORT} занят: освободите или задайте GSC_OAUTH_PORT`)
          : error,
      );
    });
  });

  const tokens = await exchange({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: REDIRECT_URI,
    code,
    grant_type: "authorization_code",
  });
  const entries: Record<string, string> = { GSC_ACCESS_TOKEN: tokens.accessToken };
  if (tokens.refreshToken) entries.GSC_REFRESH_TOKEN = tokens.refreshToken;
  const path = upsertEnv(entries);
  report(tokens, path, Object.keys(entries));
}

const mode = process.argv[2] ?? "consent";
try {
  if (mode === "refresh") await refresh();
  else if (mode === "consent") await consent();
  else {
    console.error(`неизвестный режим "${mode}": нужен consent или refresh`);
    process.exit(1);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
