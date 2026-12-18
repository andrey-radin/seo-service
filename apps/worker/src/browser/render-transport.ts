import { existsSync } from "node:fs";
import type { Transport, TransportResponse } from "@seo/crawler";
import { JobError } from "@seo/shared";

/**
 * F-T1-14 / §11.2: JS-рендер через Playwright в **browser-lane**.
 *
 * Почему не Scrapy/Scrapling/crawl4ai: это Python-рантайм плюс межпроцессный мост к
 * TypeScript-воркеру; в нативном Windows-деплое это лишний слой, а ТЗ прямо
 * требует «любой Playwright — только browser-lane» (§28.28). `playwright-core`
 * уже стоит в `@seo/worker`, Chrome — на ПК владельца.
 *
 * SSRF/DNS-pinnинг делает `@seo/crawler` ДО вызова транспорта; здесь только
 * отрисовывается проверенный URL и возвращается тот же контракт `Transport`,
 * поэтому charset, правила, evidence и лимиты остаются общими с HTTP-обходом.
 */

interface BrowserContextLike {
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
}

interface PageLike {
  goto(url: string, options?: unknown): Promise<ResponseLike | null>;
  waitForLoadState(state: string, options?: unknown): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(script: string | (() => T)): Promise<T>;
  close(): Promise<void>;
}

interface ResponseLike {
  status(): number;
  headers(): Record<string, string>;
}

interface BrowserLike {
  newContext(options?: unknown): Promise<BrowserContextLike>;
  close(): Promise<void>;
}

/** BrowserType из playwright-core (chromium/firefox/webkit). */
export interface BrowserTypeLike {
  launch(options?: unknown): Promise<BrowserLike>;
}

export interface RenderTransportOptions {
  /** Путь к Chrome/Edge; по умолчанию ищется на машине. */
  executablePath?: string;
  headless?: boolean;
  /** Ожидание после domcontentloaded перед снятием DOM, мс. */
  settleMs?: number;
  /** Инъекция BrowserType для тестов. */
  browserType?: BrowserTypeLike | null;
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

async function loadChromium(): Promise<BrowserTypeLike | null> {
  try {
    const module = (await import("playwright-core")) as unknown as { chromium?: BrowserTypeLike };
    return module.chromium ?? null;
  } catch {
    return null;
  }
}

export interface RenderTransport extends Transport {
  close(): Promise<void>;
}

/**
 * Браузер живёт весь обход и закрывается явным `close()` в `finally` хендлера,
 * даже при отмене джобы.
 */
export async function createRenderTransport(
  options: RenderTransportOptions = {},
): Promise<RenderTransport> {
  const browserType = options.browserType !== undefined ? options.browserType : await loadChromium();
  if (browserType === null) {
    throw new JobError(
      "engine_unavailable",
      "render: playwright-core не подключён — установите пакет в @seo/worker",
    );
  }
  const executablePath = options.executablePath ?? resolveExecutable();
  if (process.platform === "win32" && !executablePath) {
    throw new JobError(
      "engine_unavailable",
      "render: не найден Chrome/Edge — задайте RENDER_CHROME_PATH",
    );
  }

  const browser = await browserType.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: options.headless ?? true,
    args: ["--disable-dev-shm-usage", "--no-sandbox"],
  });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });

  let closed = false;
  const transport: RenderTransport = async (url, requestOptions) => {
    if (closed) throw new JobError("engine_unavailable", "render: транспорт закрыт");
    const page = await context.newPage();
    try {
      await context.setExtraHTTPHeaders(requestOptions.headers);
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: requestOptions.timeoutMs,
      });
      await page
        .waitForLoadState("networkidle", {
          timeout: Math.min(4_000, Math.max(500, requestOptions.timeoutMs / 4)),
        })
        .catch(() => undefined);
      await page.waitForTimeout(options.settleMs ?? 350);

      const html = await page.evaluate<string>("document.documentElement.outerHTML");
      let body = Buffer.from(html, "utf8");
      const truncated = body.length > requestOptions.maxBytes;
      if (truncated) body = body.subarray(0, requestOptions.maxBytes);

      const ttfb = await page
        .evaluate<number | null>(
          "(() => { const nav = performance.getEntriesByType('navigation')[0]; return nav && typeof nav.responseStart === 'number' ? Math.max(0, Math.round(nav.responseStart - (nav.startTime || 0))) : null; })()",
        )
        .catch(() => null);

      return {
        status: response?.status() ?? 0,
        headers: {
          ...(response?.headers() ?? {}),
          "content-type": response?.headers()["content-type"] ?? "text/html; charset=utf-8",
          "x-seocenter-rendered": "1",
        },
        body,
        truncated,
        ttfbMs: ttfb ?? 0,
      } satisfies TransportResponse;
    } finally {
      await page.close().catch(() => undefined);
    }
  };
  transport.close = async () => {
    if (closed) return;
    closed = true;
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  };
  return transport;
}
