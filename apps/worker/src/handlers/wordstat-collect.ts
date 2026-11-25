import { z } from "zod";
import { JobError, uuidSchema } from "@seo/shared";
import { regionSchema } from "@seo/tools";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-04: browser-lane сбор частотности Wordstat. «API, если он есть» — он
 * не реализован в коде, поэтому идём по запросу: Playwright открывает
 * wordstat.yandex.ru с кукисами из экспорта вордстата (смотрим в
 * C:\Temp\opencode\wordstat-session-cookies.json — файл вне репозитория).
 */

export const WORDSTAT_COOKIES_PATH =
  process.env.WORDSTAT_COOKIES_PATH ?? "C:\\Temp\\opencode\\wordstat-session-cookies.json";

interface CookieSnapshot {
  cookies: Record<string, string>;
}

function parseCookies(raw: string): Record<string, string> {
  const parsed = JSON.parse(raw) as CookieSnapshot;
  if (parsed && typeof parsed.cookies === "object") return parsed.cookies;
  throw new Error("некорректный файл кукисов Wordstat (нет объекта cookies)");
}

export interface ChromiumLike {
  launch(options?: unknown): Promise<BrowserContextLike>;
}

export interface BrowserContextLike {
  addCookies(cookies: Array<{ name: string; value: string; url?: string }>): Promise<void>;
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
}

export interface PageLike {
  goto(url: string, options?: unknown): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  press(selector: string, key: string): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  close(): Promise<void>;
  evaluate<T>(script: string | (() => T)): Promise<T>;
}

/** Как transport.ts: playwright-core подключается динамически, без зависимости в сервисе. */
async function loadChromium(): Promise<ChromiumLike | null> {
  try {
    const module = (await import("playwright-core")) as unknown as { chromium?: ChromiumLike };
    return module.chromium ?? null;
  } catch {
    return null;
  }
}

const inputSchema = z.object({
  phrases: z.array(z.string().trim().min(1).max(500)).min(1).max(200),
  region: regionSchema,
  freqType: z.enum(["base", "phrase", "exact"]).default("base"),
  projectId: uuidSchema.optional(),
});

export const WORDSTAT_URL = "https://wordstat.yandex.ru/";

export function scrapeWordstatTables(lines: readonly string[]): Array<{ phrase: string; shows: number }> {
  const out: Array<{ phrase: string; shows: number }> = [];
  for (const line of lines) {
    const m = line.match(/^(\d[\d\s.,]*)\t(.+)$/);
    const phrase = m?.[2]?.trim();
    const rawShows = m?.[1];
    if (!phrase || rawShows === undefined) continue;
    const shows = Number.parseInt(rawShows.replace(/[\s.,]/g, ""), 10);
    if (shows > 0) out.push({ phrase, shows });
  }
  return out;
}

/**
 * Вычитывает таблицы «Топы запросов» / «Запросы со словами» из DOM: колонка
 * «Число запросов» — первый числовой текст, фраза — остальной текст ряда.
 */
function wordstatPageScript(): string {
  return `(() => {
    const out = [];
    const normalize = (v) => String(v || "").replace(/\\s+/g, " ").trim();
    const showCell = (v) => v.length > 0 && /^\\d[\\d\\s.,]*$/.test(v);
    for (const table of document.querySelectorAll("table")) {
      for (const row of table.querySelectorAll("tbody tr")) {
        const cells = [...row.querySelectorAll("td")].map((c) => normalize(c.textContent ?? "")).filter(Boolean);
        let phrase = "";
        let shows = null;
        for (const cell of cells) {
          if (!phrase && cell && !showCell(cell)) phrase = cell;
          if (shows === null && phrase && cell && showCell(cell) && cell !== phrase) shows = cell;
        }
        if (phrase && shows !== null) {
          const parsed = parseInt(shows.replace(/[\\s.,]/g, ""), 10);
          if (Number.isFinite(parsed)) out.push(shows + "\\t" + phrase);
        }
      }
    }
    return out;
  })()`;
}

export interface WordstatCollectOptions {
  /** Путь к JSON-файлу кукисов вордстата (переопределение окружения для тестов). */
  cookiesPath?: string;
  /** Ожидание «Общего числа запросов» на фразу (мс). */
  rowTimeoutMs?: number;
  headless?: boolean;
  /** Тестовая инъекция chromium (иначе — динамический import). */
  chromium?: ChromiumLike | null;
}

export function createWordstatCollectHandler(
  store: DomainStore,
  options: WordstatCollectOptions = {},
): JobHandler {
  const cookiesPath = options.cookiesPath ?? WORDSTAT_COOKIES_PATH;
  const rowTimeoutMs = options.rowTimeoutMs ?? 8_000;

  return {
    id: "wordstat_collect",
    kinds: ["wordstat_collect"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "wordstat_collect: сессия Wordstat доступна только в browser-lane (§28.28)",
        );
      }
      const parsed = inputSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `wordstat_collect: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
        );
      }
      const phrases = parsed.data.phrases;

      const { readFileSync } = await import("node:fs");
      let cookies: Record<string, string>;
      try {
        cookies = parseCookies(readFileSync(cookiesPath, "utf8"));
      } catch (error) {
        throw new JobError(
          "source_unavailable",
          `wordstat_collect: файл кукисов вордстата недоступен (${cookiesPath}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const chromium = options.chromium !== undefined ? options.chromium : await loadChromium();
      if (chromium === null) {
        throw new JobError(
          "source_unavailable",
          "wordstat_collect: браузерный транспорт не подключён: установите playwright-core",
        );
      }

      const context = await chromium.launch({ headless: options.headless ?? true });
      const page = await context.newPage();
      try {
        await context.addCookies(
          Object.entries(cookies).map(([name, value]) => ({ name, value, url: WORDSTAT_URL })),
        );

        const collected: Array<{ phrase: string; shows: number }> = [];
        for (const phrase of phrases) {
          await page.goto(WORDSTAT_URL, { waitUntil: "domcontentloaded" });
          const inputSelector = "input:visible:not([type=checkbox])";
          await page.fill(inputSelector, phrase);
          await page.press(inputSelector, "Enter");
          await page.waitForTimeout(2_000);

          const deadline = Date.now() + rowTimeoutMs;
          let rows: Array<{ phrase: string; shows: number }> = [];
          while (Date.now() < deadline) {
            const lines = await page.evaluate<string[]>(wordstatPageScript());
            rows = scrapeWordstatTables(lines);
            if (rows.length > 0) break;
            await page.waitForTimeout(500);
          }
          for (const row of rows) collected.push(row);
        }

        const entries = collected.map((row) => ({
          phrase: row.phrase,
          region: parsed.data.region,
          freqType: parsed.data.freqType,
          shows: row.shows,
        }));
        if (entries.length > 0) {
          const written = await store.saveWordstatFrequencies({
            projectId: parsed.data.projectId ?? null,
            originProjectRef: "wordstat",
            entries,
          });
          ctx.log.info(`wordstat_collect: собрано частотностей: ${written} для ${phrases.length} фраз`);
        }
        return { completeness: 1 };
      } finally {
        await page.close().catch(() => undefined);
        await context.close().catch(() => undefined);
      }
    },
  };
}
