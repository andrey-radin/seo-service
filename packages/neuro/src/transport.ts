import { entryUrl, profileFor } from "./engines";
import type {
  NeuroAskInput,
  NeuroAskResult,
  NeuroEngine,
  NeuroProbeInput,
  NeuroProbeResult,
  NeuroTransport,
} from "./types";

/**
 * §13.1–13.2: браузерный транспорт нейро-проверок.
 *
 * Playwright подключается динамически: пакет не тянется в service-lane и в
 * обычную сборку. Если `playwright-core` не установлен, транспорт честно
 * отвечает `unavailable` — «движок недоступен», а не пустой ответ.
 *
 * Профиль — persistent user-data-dir из `browser_sessions` (§13.2): логин
 * пользователя, без прокси (§28.15). Прокрутка headed-сессии — на совести
 * оператора: транспорт только открывает точку входа и забирает ответ.
 */

export interface PlaywrightTransportOptions {
  /** Headed по умолчанию: логин-стены не проходят в headless. */
  headless?: boolean;
  /** Канал Chrome; `chrome` использует установленный браузер. */
  channel?: string;
  locale?: string;
  /** Максимум ожидания «ответ перестал расти». */
  settleMs?: number;
  /** Шаг опроса стабилизации. */
  pollMs?: number;
}

interface MinimalPage {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  waitForSelector(selector: string, options?: Record<string, unknown>): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string, options?: Record<string, unknown>): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
  evaluate<T>(expression: string): Promise<T>;
  url(): string;
  content(): Promise<string>;
  screenshot(options?: Record<string, unknown>): Promise<Uint8Array>;
  waitForTimeout(ms: number): Promise<void>;
}

interface MinimalContext {
  newPage(): Promise<MinimalPage>;
  pages(): MinimalPage[];
  close(): Promise<void>;
}

interface ChromiumLike {
  launchPersistentContext(
    userDataDir: string,
    options?: Record<string, unknown>,
  ): Promise<MinimalContext>;
}

const PLAYWRIGHT_MODULE = "playwright-core";

async function loadChromium(): Promise<ChromiumLike | null> {
  try {
    // Переменная, а не литерал: сборка не обязана резолвить optional-пакет.
    const moduleId: string = PLAYWRIGHT_MODULE;
    const loaded = (await import(moduleId)) as { chromium?: ChromiumLike };
    return loaded.chromium ?? null;
  } catch {
    return null;
  }
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

async function readAnswer(page: MinimalPage, selector: string): Promise<string> {
  return page.evaluate<string>(
    `(() => {
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      return nodes.map((node) => (node.innerText || node.textContent || "").trim()).join("\\n\\n").trim();
    })()`,
  );
}

async function readLinks(page: MinimalPage): Promise<Array<{ href: string; text: string }>> {
  return page.evaluate<Array<{ href: string; text: string }>>(
    `(() => Array.from(document.querySelectorAll("a[href]")).slice(0, 500).map((anchor) => ({
      href: anchor.href,
      text: (anchor.innerText || anchor.textContent || "").trim(),
    })))()`,
  );
}

/** Ждёт, пока текст ответа перестанет расти; возвращает последний снимок. */
async function waitForStableAnswer(
  page: MinimalPage,
  selector: string,
  timeoutMs: number,
  settleMs: number,
  pollMs: number,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let previous = "";
  let stableFor = 0;
  while (Date.now() < deadline) {
    const current = await readAnswer(page, selector);
    if (current.length > 0 && current === previous) {
      stableFor += pollMs;
      if (stableFor >= settleMs) return current;
    } else {
      stableFor = 0;
      previous = current;
    }
    await page.waitForTimeout(pollMs);
  }
  return previous;
}

async function pageText(page: MinimalPage): Promise<string> {
  try {
    return await page.evaluate<string>("document.body ? document.body.innerText : ''");
  } catch {
    return "";
  }
}

function failureFromPage(
  engine: NeuroEngine,
  finalUrl: string,
  text: string,
): NeuroAskResult {
  const profile = profileFor(engine);
  const normalized = text.toLowerCase();
  if (profile.captchaMarkers.some((marker) => normalized.includes(marker))) {
    return { ok: false, status: "captcha", reason: "движок показал капчу" };
  }
  if (
    /\/(login|signin|sign-in|auth|account)\b/i.test(finalUrl) ||
    profile.loginMarkers.some((marker) => normalized.includes(marker))
  ) {
    return { ok: false, status: "login_required", reason: "движок требует входа" };
  }
  return { ok: false, status: "no_answer", reason: "ответ не появился за отведённое время" };
}

export function createPlaywrightTransport(
  options: PlaywrightTransportOptions = {},
): NeuroTransport {
  const headless = options.headless ?? false;
  const channel = options.channel ?? "chrome";
  const locale = options.locale ?? "ru-RU";
  const settleMs = options.settleMs ?? 4_000;
  const pollMs = options.pollMs ?? 1_000;

  return {
    id: "playwright",

    async ask(input: NeuroAskInput): Promise<NeuroAskResult> {
      const chromium = await loadChromium();
      if (chromium === null) {
        return {
          ok: false,
          status: "unavailable",
          reason: `браузерный транспорт не подключён: установите ${PLAYWRIGHT_MODULE} и задайте NEURO_TRANSPORT=playwright`,
        };
      }

      const profile = profileFor(input.engine);
      let context: MinimalContext | null = null;
      try {
        context = await chromium.launchPersistentContext(input.profilePath, {
          headless,
          channel,
          locale,
          viewport: { width: 1440, height: 900 },
        });
        const page = context.pages()[0] ?? (await context.newPage());

        if (profile.promptSelector === null) {
          await page.goto(entryUrl(input.engine, input.prompt), {
            waitUntil: "domcontentloaded",
            timeout: input.timeoutMs,
          });
        } else {
          await page.goto(profile.entryUrlTemplate, {
            waitUntil: "domcontentloaded",
            timeout: input.timeoutMs,
          });
          await page.waitForSelector(profile.promptSelector, { timeout: input.timeoutMs });
          await page.fill(profile.promptSelector, input.prompt);
          if (profile.submitSelector !== null) {
            await page.click(profile.submitSelector, { timeout: input.timeoutMs });
          } else {
            await page.keyboard.press("Enter");
          }
        }

        try {
          await page.waitForSelector(profile.answerSelector, { timeout: input.timeoutMs });
        } catch {
          const finalUrl = page.url();
          return failureFromPage(input.engine, finalUrl, await pageText(page));
        }

        const text = await waitForStableAnswer(
          page,
          profile.answerSelector,
          input.timeoutMs,
          settleMs,
          pollMs,
        );
        if (text.length === 0) {
          return failureFromPage(input.engine, page.url(), await pageText(page));
        }

        const [html, links, shot] = await Promise.all([
          page.content(),
          readLinks(page),
          page.screenshot({ type: "png", fullPage: false }).catch(() => null),
        ]);

        return {
          ok: true,
          snapshot: {
            engine: input.engine,
            finalUrl: page.url(),
            html,
            text,
            links,
            screenshotBase64: shot === null ? null : base64(shot),
            capturedAt: new Date().toISOString(),
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, status: "unavailable", reason: `сбой браузерного транспорта: ${message}` };
      } finally {
        await context?.close().catch(() => undefined);
      }
    },

    /**
     * §13.2: проверка живучести сессии без отправки промпта. Открываем точку
     * входа и смотрим, не логин-стена ли это. Селектор ответа не ждём: его
     * отсутствие — норма для пустой страницы.
     */
    async probe(input: NeuroProbeInput): Promise<NeuroProbeResult> {
      const chromium = await loadChromium();
      if (chromium === null) {
        return {
          ok: false,
          status: "unavailable",
          reason: `браузерный транспорт не подключён: установите ${PLAYWRIGHT_MODULE}`,
        };
      }

      const profile = profileFor(input.engine);
      let context: MinimalContext | null = null;
      try {
        context = await chromium.launchPersistentContext(input.profilePath, {
          headless,
          channel,
          locale,
          viewport: { width: 1440, height: 900 },
        });
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(entryUrl(input.engine, ""), {
          waitUntil: "domcontentloaded",
          timeout: input.timeoutMs,
        });

        const normalized = (await pageText(page)).toLowerCase();
        if (profile.captchaMarkers.some((marker) => normalized.includes(marker))) {
          return { ok: false, status: "captcha", reason: "движок показал капчу" };
        }
        if (/\/(login|signin|sign-in|auth|account)\b/i.test(page.url())) {
          return { ok: false, status: "login_required", reason: "движок требует входа" };
        }
        if (profile.promptSelector !== null) {
          const visible = await page
            .waitForSelector(profile.promptSelector, { timeout: Math.min(input.timeoutMs, 15_000) })
            .then(() => true)
            .catch(() => false);
          if (!visible) {
            const loginish = profile.loginMarkers.some((marker) => normalized.includes(marker));
            return {
              ok: false,
              status: loginish ? "login_required" : "unavailable",
              reason: loginish
                ? "сессия требует входа: поле промпта недоступно"
                : "поле промпта не найдено — проверьте профиль/разметку движка",
            };
          }
        }
        return { ok: true, finalUrl: page.url() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, status: "unavailable", reason: `сбой браузерного транспорта: ${message}` };
      } finally {
        await context?.close().catch(() => undefined);
      }
    },
  };
}

/** Транспорт-заглушка для окружений без браузера: честный `unavailable`. */
export function createUnavailableTransport(reason: string): NeuroTransport {
  return {
    id: "unavailable",
    ask: () => Promise.resolve({ ok: false, status: "unavailable", reason }),
    probe: () => Promise.resolve({ ok: false, status: "unavailable", reason }),
  };
}
