/**
 * docs/specs/neuro-sessions.md §1–2: ручной вход и прогрев браузерных
 * сессий. Запуск из apps/worker:
 *
 *   pnpm --filter @seo/worker exec tsx scripts/neuro-session.ts login --engine yandex
 *   pnpm --filter @seo/worker exec tsx scripts/neuro-session.ts login --session <uuid>
 *   pnpm --filter @seo/worker exec tsx scripts/neuro-session.ts warmup --engine yandex
 *   pnpm --filter @seo/worker exec tsx scripts/neuro-session.ts login --wordstat
 *
 * login   — headed-браузер на точке входа движка; пользователь логинится,
 *           закрывает окно или жмёт Ctrl+C. Профиль хранит cookies сам.
 * warmup  — короткий «человеческий» обход homeUrl/точки входа для прогрева
 *           профиля (5–15 с паузы, без логина).
 * --wordstat — режим Wordstat: профиль из WORDSTAT_PROFILE_DIR (default
 *           data/profiles/wordstat), после закрытия сохраняет
 *           storageState в WORDSTAT_STORAGE_STATE_PATH и cookies в
 *           WORDSTAT_COOKIES_PATH.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { NEURO_ENGINES, profileFor } from "@seo/neuro";
import type { NeuroEngine } from "@seo/neuro";
import { chromium, type BrowserContext } from "playwright-core";

loadRuntimeDotEnv(defaultDotEnvPaths());

interface Args {
  action: "login" | "warmup";
  engine: NeuroEngine;
  profile: string | null;
  sessionId: string | null;
  workspaceId: string | null;
  wordstat: boolean;
  headless: boolean;
}

function parseArgs(argv: string[]): Args {
  const [action, ...rest] = argv;
  if (action !== "login" && action !== "warmup") {
    throw new Error("usage: neuro-session.ts <login|warmup> [--engine yandex] [--profile path] [--session uuid] [--workspace uuid] [--wordstat] [--headless]");
  }
  const args: Args = {
    action,
    engine: "yandex",
    profile: null,
    sessionId: null,
    workspaceId: null,
    wordstat: false,
    headless: false,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (flag === "--engine" && value) {
      if (!(NEURO_ENGINES as readonly string[]).includes(value)) {
        throw new Error(`неизвестный движок «${value}»; допустимы: ${NEURO_ENGINES.join(", ")}`);
      }
      args.engine = value as NeuroEngine;
      i += 1;
    } else if (flag === "--profile" && value) {
      args.profile = value;
      i += 1;
    } else if (flag === "--session" && value) {
      args.sessionId = value;
      i += 1;
    } else if (flag === "--workspace" && value) {
      args.workspaceId = value;
      i += 1;
    } else if (flag === "--wordstat") {
      args.wordstat = true;
    } else if (flag === "--headless") {
      args.headless = true;
    } else {
      throw new Error(`неизвестный аргумент «${flag}»`);
    }
  }
  return args;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rand(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min));
}

/**
 * Профиль из browser_sessions по id. RLS требует `app.workspace_id` —
 * берём из --workspace или APP_WORKSPACE_ID; для проекта wolf это
 * e322c917-0b96-4d70-948d-3703ddadda8f.
 */
async function profileFromSession(
  sessionId: string,
  workspaceId: string,
): Promise<{ profilePath: string; engine: NeuroEngine | null }> {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`set app.workspace_id = '${workspaceId.replace(/'/g, "")}'`);
    const result = await client.query(
      "select profile_path, engine from browser_sessions where id = $1 limit 1",
      [sessionId],
    );
    const row = result.rows[0] as { profile_path: string; engine: string | null } | undefined;
    if (!row) throw new Error(`сессия ${sessionId} не найдена в workspace ${workspaceId}`);
    return { profilePath: row.profile_path, engine: row.engine as NeuroEngine | null };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function runWordstat(headless: boolean): Promise<void> {
  const profileDir = process.env.WORDSTAT_PROFILE_DIR ?? resolve("data/profiles/wordstat");
  const statePath = process.env.WORDSTAT_STORAGE_STATE_PATH ?? resolve("data/wordstat-session-state.json");
  const cookiesPath = process.env.WORDSTAT_COOKIES_PATH ?? resolve("data/wordstat-session-cookies.json");
  mkdirSync(profileDir, { recursive: true });
  console.log(`[wordstat] профиль: ${profileDir}`);
  console.log("[wordstat] войдите в Яндекс ID в открывшемся окне, затем закройте его или Ctrl+C.");

  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    channel: "chrome",
    viewport: { width: 1280, height: 900 },
    locale: "ru-RU",
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });
  // Google смотрит navigator.webdriver — прячем его до загрузки страниц.
  await context.addInitScript("Object.defineProperty(navigator, 'webdriver', { get: () => undefined })");
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("https://wordstat.yandex.ru/", { waitUntil: "domcontentloaded" });
    await waitForClose(context);
    const cookies = await context.cookies();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(statePath, JSON.stringify(await context.storageState(), null, 2));
    writeFileSync(cookiesPath, JSON.stringify({ cookies }, null, 2));
    console.log(`[wordstat] сохранено: state=${statePath}, cookies=${cookiesPath} (${cookies.length} шт.)`);
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Ждём закрытия окна пользователем или Ctrl+C. */
async function waitForClose(context: BrowserContext): Promise<void> {
  await new Promise<void>((resolvePromise) => {
    const timer = setInterval(() => {
      if (context.pages().length === 0) finish();
    }, 2_000);
    const finish = () => {
      clearInterval(timer);
      process.off("SIGINT", finish);
      context.off("close", finish);
      resolvePromise();
    };
    process.on("SIGINT", finish);
    context.on("close", finish);
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.wordstat) {
    await runWordstat(args.headless);
    return;
  }

  let profilePath = args.profile;
  let engine = args.engine;
  if (args.sessionId) {
    const workspaceId = args.workspaceId ?? process.env.APP_WORKSPACE_ID;
    if (!workspaceId) {
      throw new Error("для --session нужен --workspace <uuid> или APP_WORKSPACE_ID в .env");
    }
    const session = await profileFromSession(args.sessionId, workspaceId);
    profilePath = profilePath ?? session.profilePath;
    if (session.engine) engine = session.engine;
  }
  if (!profilePath) {
    throw new Error("нужен --profile <path> или --session <uuid> (либо --wordstat)");
  }
  mkdirSync(dirname(resolve(profilePath)), { recursive: true });

  const profile = profileFor(engine);
  // Для login открываем «домашнюю» страницу: там кнопка входа в аккаунт.
  const url = profile.homeUrl;
  console.log(`[${args.action}] движок=${engine} профиль=${profilePath}`);
  console.log(`[${args.action}] откройте ${url}`);
  if (args.action === "login") {
    console.log("[login] войдите в аккаунт движка, затем закройте окно или Ctrl+C.");
  }

  const context = await chromium.launchPersistentContext(resolve(profilePath), {
    headless: args.headless,
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    locale: "ru-RU",
    // Google блокирует вход в «небезопасном» браузере автоматизации:
    // убираем --enable-automation и webdriver-флаг.
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });
  await context.addInitScript("Object.defineProperty(navigator, 'webdriver', { get: () => undefined })");
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => undefined);

    if (args.action === "warmup") {
      // Человеческий обход: home → точка входа → home, паузы 5–15 с.
      const stops = [profile.homeUrl, profile.entryUrlTemplate.replace("{query}", "test"), profile.homeUrl];
      for (const stop of stops) {
        await page.goto(stop, { waitUntil: "domcontentloaded" }).catch(() => undefined);
        await sleep(rand(5_000, 15_000));
      }
      console.log("[warmup] готово.");
      return;
    }

    await waitForClose(context);
    console.log("[login] сессия сохранена в профиле.");
  } finally {
    await context.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
