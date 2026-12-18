import { entryUrl, profileFor } from "./engines";
import {
  detectSmartCaptchaSitekey,
  injectSmartCaptchaToken,
  type CaptchaSolver,
} from "./captcha";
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

export interface PlaywrightProxy {
  server: string;
  username?: string;
  password?: string;
}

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
  /**
   * docs/specs/neuro-sessions.md §3: прокси browser-транспорта
   * (резидентский IP снижает частоту капчи у Яндекса).
   */
  proxy?: PlaywrightProxy | null;
  /**
   * docs/specs/neuro-sessions.md §4: fallback-солвер SmartCaptcha.
   * `null`/отсутствует — поведение прежнее (честный статус `captcha`).
   */
  captchaSolver?: CaptchaSolver | null;
  /**
   * docs/specs/neuro-sessions.md §2: один лёгкий заход на homeUrl движка
   * перед первым ask по профилю за процесс — «прогрев» сессии.
   */
  warmup?: boolean;
}

/**
 * `NEURO_BROWSER_PROXY` → playwright `proxy`. Принимает
 * `http(s)://[user:pass@]host:port`, `socks5://...` и голый `host:port`
 * (трактуется как http). Невалидный ввод → `null` + причина в reason.
 */
export function parseProxyUrl(
  raw: string | null | undefined,
): { proxy: PlaywrightProxy | null; reason: string | null } {
  const value = raw?.trim();
  if (!value) return { proxy: null, reason: null };
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
    const url = new URL(withScheme);
    if (!url.hostname) return { proxy: null, reason: "NEURO_BROWSER_PROXY: пустой host" };
    const scheme = url.protocol.replace(":", "");
    if (!["http", "https", "socks5", "socks4"].includes(scheme)) {
      return { proxy: null, reason: `NEURO_BROWSER_PROXY: неподдерживаемая схема ${url.protocol}` };
    }
    const server = `${scheme}://${url.host}`;
    const username = url.username ? decodeURIComponent(url.username) : undefined;
    const password = url.password ? decodeURIComponent(url.password) : undefined;
    return { proxy: { server, username, password }, reason: null };
  } catch {
    return { proxy: null, reason: `NEURO_BROWSER_PROXY: невалидный URL «${value}»` };
  }
}

interface MinimalPage {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  reload(options?: Record<string, unknown>): Promise<unknown>;
  waitForSelector(selector: string, options?: Record<string, unknown>): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string, options?: Record<string, unknown>): Promise<void>;
  keyboard: {
    press(key: string): Promise<void>;
    type?(text: string): Promise<void>;
    insertText?(text: string): Promise<void>;
  };
  evaluate<T>(expression: string): Promise<T>;
  url(): string;
  content(): Promise<string>;
  screenshot(options?: Record<string, unknown>): Promise<Uint8Array>;
  waitForTimeout(ms: number): Promise<void>;
}

interface MinimalContext {
  newPage(): Promise<MinimalPage>;
  pages(): MinimalPage[];
  addInitScript(script: string | (() => void)): Promise<void>;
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
      // Селекторы могут пересекаться (родитель и ребёнок оба совпали) —
      // берём только внешние узлы, иначе текст задваивается.
      const outer = nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
      return outer.map((node) => (node.innerText || node.textContent || "").trim()).join("\\n\\n").trim();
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

/**
 * Ввод промпта. contenteditable-редакторы (Quill в Gemini) не принимают
 * `fill`: текст визуально появляется, но внутренняя модель редактора пуста —
 * send-кнопка и Enter молча не срабатывают (живой прогон 2026-12-05).
 * Для них — клик в поле и настоящие keystrokes через keyboard.type.
 */
async function enterPrompt(
  page: MinimalPage,
  selector: string,
  prompt: string,
): Promise<void> {
  const contentEditable = await page
    .evaluate<boolean>(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return el instanceof HTMLElement && el.isContentEditable;
      })()`,
    )
    .catch(() => false);
  if (!contentEditable) {
    await page.fill(selector, prompt);
    return;
  }
  await page.click(selector, { timeout: 15_000 });
  const keyboard = page.keyboard;
  if (typeof keyboard.type === "function") {
    await keyboard.type(prompt);
  } else if (typeof keyboard.insertText === "function") {
    await keyboard.insertText(prompt);
  } else {
    await page.fill(selector, prompt);
  }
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

/** Прогретые за процесс профили: warmup — один раз на profilePath. */
const warmedProfiles = new Set<string>();

function launchOptions(
  options: PlaywrightTransportOptions,
  headless: boolean,
  channel: string,
  locale: string,
): Record<string, unknown> {
  const launch: Record<string, unknown> = {
    headless,
    channel,
    locale,
    viewport: { width: 1440, height: 900 },
    // Антидетект для Google-логина: без --enable-automation и webdriver.
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  };
  if (options.proxy) {
    launch.proxy = {
      server: options.proxy.server,
      ...(options.proxy.username ? { username: options.proxy.username } : {}),
      ...(options.proxy.password ? { password: options.proxy.password } : {}),
    };
  }
  return launch;
}

/**
 * §4 specs/neuro-sessions: попытка решить SmartCaptcha через солвер.
 * Детект sitekey → solve → inject токена → reload → повторная проверка.
 * `true` — страницу перезагрузили, вызывающий код должен повторить ожидание.
 */
async function attemptCaptchaSolve(
  page: MinimalPage,
  solver: CaptchaSolver,
): Promise<boolean> {
  const sitekey = await detectSmartCaptchaSitekey((expr) => page.evaluate(expr));
  if (sitekey === null) return false;
  const userAgent = await page.evaluate<string>("navigator.userAgent").catch(() => undefined);
  const solved = await solver.solveYandexSmart({
    sitekey,
    pageUrl: page.url(),
    userAgent,
  });
  if (!solved.ok) return false;
  const injected = await injectSmartCaptchaToken((expr) => page.evaluate(expr), solved.token);
  if (!injected) return false;
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
  return true;
}

export function createPlaywrightTransport(
  options: PlaywrightTransportOptions = {},
): NeuroTransport {
  const headless = options.headless ?? false;
  const channel = options.channel ?? "chrome";
  const locale = options.locale ?? "ru-RU";
  const settleMs = options.settleMs ?? 4_000;
  const pollMs = options.pollMs ?? 1_000;
  const warmup = options.warmup ?? true;
  const solver = options.captchaSolver ?? null;
  const launch = () => launchOptions(options, headless, channel, locale);

  /** Лёгкий прогрев профиля: homeUrl + короткая пауза, один раз на процесс. */
  async function warmProfile(page: MinimalPage, profilePath: string, engine: NeuroEngine): Promise<void> {
    if (!warmup || warmedProfiles.has(profilePath)) return;
    warmedProfiles.add(profilePath);
    try {
      await page.goto(profileFor(engine).homeUrl, {
        waitUntil: "domcontentloaded",
        timeout: 15_000,
      });
      await page.waitForTimeout(3_000 + Math.floor(Math.random() * 5_000));
    } catch {
      // Прогрев — best-effort: недоступность homeUrl не блокирует проверку.
    }
  }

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
        context = await chromium.launchPersistentContext(input.profilePath, launch());
        // Строкой, не функцией: tsx/esbuild оборачивает function в __name(),
        // которого нет в контексте страницы — init-скрипт падал и webdriver
        // оставался true (Google это детектит и глушит отправку).
        await context.addInitScript(
          "Object.defineProperty(navigator, 'webdriver', { get: () => undefined })",
        );
        const page = context.pages()[0] ?? (await context.newPage());
        await warmProfile(page, input.profilePath, input.engine);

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
          await enterPrompt(page, profile.promptSelector, input.prompt);
          if (profile.submitSelector !== null) {
            let clicked = false;
            try {
              // Кнопка отправки — самое ломкое место вёрстки: ждём недолго,
              // при промахе пробуем Enter (фокус уже в поле промпта).
              await page.click(profile.submitSelector, {
                timeout: Math.min(input.timeoutMs, 15_000),
              });
              clicked = true;
            } catch {
              // Enter ниже.
            }
            if (!clicked) {
              await page.keyboard.press("Enter");
              // Некоторые чат-UI (Gemini) игнорят Enter и требуют клик по
              // кнопке — ищем её по aria-label/class в DOM (живой прогон
              // 2026-12-05: send-кнопка Gemini не ловится CSS-селектором).
              await page.waitForTimeout(1_500);
              await page
                .evaluate(
                  `(() => {
                    const el = Array.from(document.querySelectorAll("button, [role='button'], [class*='send']"))
                      .find((node) => /send|отправ|submit/i.test(
                        (node.getAttribute("aria-label") ?? "") + " " +
                        (typeof node.className === "string" ? node.className : "")
                      ));
                    if (el) { el.click(); return true; }
                    return false;
                  })()`,
                )
                .catch(() => false);
            }
          } else {
            await page.keyboard.press("Enter");
          }
        }

        let answerReady = true;
        try {
          await page.waitForSelector(profile.answerSelector, { timeout: input.timeoutMs });
        } catch {
          answerReady = false;
          // §4: капча — один fallback через солвер, затем reload и повтор.
          if (solver !== null && (await attemptCaptchaSolve(page, solver))) {
            try {
              await page.waitForSelector(profile.answerSelector, { timeout: input.timeoutMs });
              answerReady = true;
            } catch {
              answerReady = false;
            }
          }
          if (!answerReady) {
            const finalUrl = page.url();
            return failureFromPage(input.engine, finalUrl, await pageText(page));
          }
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
        context = await chromium.launchPersistentContext(input.profilePath, launch());
        // Строкой, не функцией: tsx/esbuild оборачивает function в __name(),
        // которого нет в контексте страницы — init-скрипт падал и webdriver
        // оставался true (Google это детектит и глушит отправку).
        await context.addInitScript(
          "Object.defineProperty(navigator, 'webdriver', { get: () => undefined })",
        );
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(entryUrl(input.engine, ""), {
          waitUntil: "domcontentloaded",
          timeout: input.timeoutMs,
        });

        let normalized = (await pageText(page)).toLowerCase();
        const looksLikeCaptcha =
          profile.captchaMarkers.some((marker) => normalized.includes(marker)) ||
          (await detectSmartCaptchaSitekey((expr) => page.evaluate(expr))) !== null;
        if (looksLikeCaptcha && solver !== null && (await attemptCaptchaSolve(page, solver))) {
          normalized = (await pageText(page)).toLowerCase();
        }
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
