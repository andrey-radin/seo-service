import { existsSync } from "node:fs";
import { JobError } from "@seo/shared";

/**
 * GAP-02 / §11.1 (F5b): browser-метод SERP через Playwright в **browser-lane**.
 *
 * Отличие от `render-transport.ts`: здесь страница выдачи, а не произвольный
 * URL, поэтому важны pacing (пауза между запросами — защита от бана) и
 * честная передача HTML провайдеру, который сам решает, капча это или выдача.
 *
 * Solve-сервисы капчи и обход login-стенки запрещены (§28): транспорт только
 * отдаёт HTML, а `@seo/serp` превращает капчу/login в отказ.
 *
 * `playwright-core` уже стоит в `@seo/worker`, Chrome/Edge — на машине владельца
 * (тот же бинарь, что и для renderJs).
 */

interface BrowserContextLike {
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
}

interface PageLike {
  goto(url: string, options?: unknown): Promise<unknown>;
  waitForLoadState(state: string, options?: unknown): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(script: string | (() => T)): Promise<T>;
  close(): Promise<void>;
}

/** BrowserType из playwright-core (chromium/firefox/webkit). */
export interface SerpBrowserTypeLike {
  launch(options?: unknown): Promise<{
    newContext(options?: unknown): Promise<BrowserContextLike>;
    close(): Promise<void>;
  }>;
}

export interface SerpTransportOptions {
  /** Путь к Chrome/Edge; по умолчанию ищется на машине. */
  executablePath?: string;
  headless?: boolean;
  /** Задержка перед КАЖДЫМ запросом, мс (pacing). */
  pacingMs?: number;
  /** Таймаут навигации, мс. */
  timeoutMs?: number;
  /** Ожидание после domcontentloaded, мс. */
  settleMs?: number;
  /** Инъекция BrowserType для тестов (null — playwright недоступен). */
  browserType?: SerpBrowserTypeLike | null;
  /** Инъекция sleep для тестов pacing. */
  sleep?: (ms: number) => Promise<void>;
  /** User-Agent страницы выдачи. */
  userAgent?: string;
}

export interface SerpTransport {
  /** Открывает страницу выдачи и возвращает её HTML. */
  fetchHtml(url: string): Promise<string>;
  close(): Promise<void>
}

const EXECUTABLE_CANDIDATES = [
  process.env.RENDER_CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].filter((value): value is string => Boolean(value));

function resolveExecutable(): string | null {
  if (process.platform !== "win32") return EXECUTABLE_CANDIDATES.at(-1) ?? null;
  return EXECUTABLE_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null;
}

async function loadChromium(): Promise<SerpBrowserTypeLike | null> {
  try {
    const module = (await import("playwright-core")) as unknown as { chromium?: SerpBrowserTypeLike };
    return module.chromium ?? null;
  } catch {
    return null;
  }
}

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Одна страница на запрос: выдача Яндекса/Google тяжёлая и кэширует DOM,
 * переиспользование одной страницы дало бы позиции предыдущего запроса.
 */
export async function createSerpTransport(
  options: SerpTransportOptions = {},
): Promise<SerpTransport> {
  const browserType = options.browserType !== undefined ? options.browserType : await loadChromium();
  if (browserType === null) {
    throw new JobError(
      "engine_unavailable",
      "serp browser: playwright-core не подключён — установите пакет в @seo/worker",
    );
  }
  const executablePath = options.executablePath ?? resolveExecutable();
  if (process.platform === "win32" && !executablePath) {
    throw new JobError(
      "engine_unavailable",
      "serp browser: не найден Chrome/Edge — задайте RENDER_CHROME_PATH",
    );
  }

  const browser = await browserType.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: options.headless ?? true,
    args: ["--disable-dev-shm-usage", "--no-sandbox"],
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent: options.userAgent ?? DESKTOP_UA,
    viewport: { width: 1366, height: 900 },
    locale: "ru-RU",
  });
  await context.setExtraHTTPHeaders({ "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.5" });

  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pacingMs = options.pacingMs ?? 0;
  const timeoutMs = options.timeoutMs ?? 30_000;

  let closed = false;
  let lastFetchAt = 0;

  const transport: SerpTransport = {
    async fetchHtml(url) {
      if (closed) throw new JobError("engine_unavailable", "serp browser: транспорт закрыт");
      // Pacing считаем от конца предыдущего запроса — суммарная частота остаётся
      // ниже порога, даже если сама выдача открывается быстро.
      if (pacingMs > 0 && lastFetchAt > 0) {
        const wait = pacingMs - (Date.now() - lastFetchAt);
        if (wait > 0) await sleep(wait);
      }
      const page = await context.newPage();
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page
          .waitForLoadState("networkidle", { timeout: Math.min(5_000, Math.max(500, timeoutMs / 4)) })
          .catch(() => undefined);
        await page.waitForTimeout(options.settleMs ?? 400);
        const html = await page.evaluate<string>("document.documentElement.outerHTML");
        if (!html || html.trim().length === 0) {
          throw new JobError("source_unavailable", "serp browser: пустой DOM страницы выдачи");
        }
        return html;
      } finally {
        lastFetchAt = Date.now();
        await page.close().catch(() => undefined);
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
  return transport;
}
