import { NextResponse } from "next/server";
import { z } from "zod";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { getCurrentUser } from "@/lib/session";
import { writeAuditLog } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §25 / §28: admin задаёт ключи интеграций через UI. Значения пишутся ТОЛЬКО
 * в локальный .env (вне git), никогда не возвращаются и не логируются.
 * Пустая строка = удалить ключ из .env.
 */

const KEY_DEFS: Record<string, string> = {
  YANDEX_SEARCH_API_KEY: "Ключ Search API (AI Studio / OAuth)",
  YANDEX_FOLDER_ID: "Идентификатор каталога Yandex Cloud",
  YANDEX_WEBMASTER_TOKEN: "OAuth-токен Яндекс.Вебмастера",
  YANDEX_WEBMASTER_USER_ID: "user_id Вебмастера",
  YANDEX_WEBMASTER_HOST_ID: "host_id Вебмастера (например https:host.ru:443)",
  YANDEX_CLOUD_WORDSTAT_API_KEY: "Ключ Yandex Cloud Wordstat",
  YANDEX_CLOUD_WORDSTAT_FOLDER_ID: "Каталог Wordstat",
  GOOGLE_PSI_API_KEY: "Ключ Google PageSpeed Insights",
  GSC_ACCESS_TOKEN: "Google Search Console OAuth-токен",
  GSC_REFRESH_TOKEN: "Google Search Console refresh-токен (автообновление)",
  GSC_SITE_URL: "GSC property (https://domain.ru/)",
  GOOGLE_OAUTH_CLIENT_ID: "Google OAuth client ID (для автообновления GSC)",
  GOOGLE_OAUTH_CLIENT_SECRET: "Google OAuth client secret (для автообновления GSC)",
  INDEXNOW_KEY: "Ключ IndexNow",
  METRIKA_COUNTER_ID: "Номер счётчика Яндекс.Метрики",
  METRIKA_OAUTH_TOKEN: "OAuth-токен Метрики",
  LLM_API_KEY: "Ключ LLM-провайдера (OpenAI-compatible)",
  LLM_BASE_URL: "Базовый URL LLM (например https://plusvibeapi.ru/v1)",
  LLM_MODEL: "Модель LLM по умолчанию",
  TELEGRAM_BOT_TOKEN: "Токен Telegram-бота для уведомлений",
  TELEGRAM_CHAT_ID: "Чат/канал Telegram для уведомлений",
  SMTP_HOST: "SMTP-хост для email-уведомлений",
  SMTP_PORT: "SMTP-порт (587 STARTTLS / 465 TLS)",
  SMTP_SECURE: "SMTP implicit TLS (true для порта 465)",
  SMTP_USER: "SMTP-логин",
  SMTP_PASS: "SMTP-пароль",
  SMTP_FROM: "Адрес отправителя email",
  SMTP_TO: "Получатели email через запятую",
};

const bodySchema = z.object({
  values: z.record(z.string().min(1).max(200), z.string().max(4000)),
});

function envPath(): string {
  // Корень монорепо: cwd при dev = apps/web; при прочих запуск guard вернёт 500.
  const candidates = [
    process.env.SEO_ENV_PATH,
    new URL("../../../.env", `file://${process.cwd().replace(/\\/g, "/")}/x`).pathname,
    "D:/template/.env",
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? "";
}

function mask(value: string | undefined): string | null {
  if (!value) return null;
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

function readEnvMap(path: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!path || !existsSync(path)) return map;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined) map.set(m[1], m[2]);
  }
  return map;
}

function writeEnvMap(path: string, map: Map<string, string>): void {
  const rest = path && existsSync(path)
    ? readFileSync(path, "utf8")
        .split(/\r?\n/)
        .filter((line) => line && !/^([A-Z0-9_]+)=/.test(line))
    : [];
  const lines = [...map.entries()].map(([k, v]) => `${k}=${v}`);
  writeFileSync(path, [...rest, ...lines].join("\n") + "\n", "utf8");
}

async function GETImpl() {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const path = envPath();
  const env = readEnvMap(path);
  const keys = Object.entries(KEY_DEFS).map(([name, description]) => ({
    name,
    description,
    configured: env.has(name),
    masked: mask(env.get(name)),
  }));
  return NextResponse.json({ keys, envPath: path || "(.env не найден)" });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }
  const path = envPath();
  if (!path) {
    return NextResponse.json({ error: ".env не найден" }, { status: 500 });
  }
  const env = readEnvMap(path);
  const changed: string[] = [];
  for (const [name, raw] of Object.entries(parsed.data.values)) {
    if (!(name in KEY_DEFS)) continue;
    const value = raw.trim();
    if (value === "") {
      if (env.delete(name)) changed.push(name);
    } else {
      env.set(name, value);
      changed.push(name);
    }
  }
  if (changed.length > 0) writeEnvMap(path, env);
  await withWorkspace(user.workspaceId, () => writeAuditLog(getDb(), {
    userId: user.id,
    action: "admin.env.update",
    target: changed.join(",") || "(none)",
    ip: clientIpFromHeader(request),
  })).catch(() => undefined);
  return NextResponse.json({ ok: true, changed, restartRequired: true });
}

export const GET = withUiApiError("GET /api/admin/env-keys", GETImpl);
export const POST = withUiApiError("POST /api/admin/env-keys", POSTImpl);
