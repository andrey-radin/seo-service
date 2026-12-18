/**
 * docs/specs/neuro-sessions.md §4: fallback-решение Yandex SmartCaptcha
 * через 2captcha API v1 (`in.php`/`res.php`, `json=1`, `method=yandex`).
 *
 * Порт `CaptchaSolver` отделён от HTTP, чтобы транспорт и тесты не зависели
 * от сети. Без ключа солвер просто не создаётся — поведение прежнее.
 */

export interface CaptchaSolveInput {
  /** `data-sitekey` виджета SmartCaptcha. */
  sitekey: string;
  /** Полный URL страницы, где показана капча. */
  pageUrl: string;
  userAgent?: string;
}

export type CaptchaSolveResult =
  | { ok: true; token: string }
  | { ok: false; reason: string };

export interface CaptchaSolver {
  solveYandexSmart(input: CaptchaSolveInput): Promise<CaptchaSolveResult>;
}

export interface TwoCaptchaSolverOptions {
  /** Базовый URL API; по умолчанию https://2captcha.com. */
  baseUrl?: string;
  /** Полл до готовности решения, мс. */
  timeoutMs?: number;
  /** Интервал между опросами res.php, мс. */
  pollMs?: number;
  /** Инъекция fetch для тестов. */
  fetchImpl?: typeof fetch;
  /** Инъекция sleep для тестов. */
  sleep?: (ms: number) => Promise<void>;
}

interface InResponse {
  status: number;
  request: string;
}

interface ResResponse {
  status: number;
  request: string;
}

/** 2captcha отвечает `OK|...` plain-text или JSON при `json=1`. */
function parseResponse(body: unknown): InResponse | ResResponse | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.status !== "number" || typeof record.request !== "string") return null;
  return { status: record.status, request: record.request };
}

export function createTwoCaptchaSolver(
  apiKey: string,
  options: TwoCaptchaSolverOptions = {},
): CaptchaSolver {
  const baseUrl = options.baseUrl ?? "https://2captcha.com";
  const inUrl = `${baseUrl}/in.php`;
  const resUrl = `${baseUrl}/res.php`;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pollMs = options.pollMs ?? 5_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async solveYandexSmart(input: CaptchaSolveInput): Promise<CaptchaSolveResult> {
      const submit = new URL(inUrl);
      submit.searchParams.set("key", apiKey);
      submit.searchParams.set("method", "yandex");
      submit.searchParams.set("sitekey", input.sitekey);
      submit.searchParams.set("pageurl", input.pageUrl);
      submit.searchParams.set("json", "1");
      if (input.userAgent) submit.searchParams.set("userAgent", input.userAgent);

      let taskId: string;
      try {
        const response = await fetchImpl(submit.toString());
        const parsed = parseResponse(await response.json().catch(() => null));
        if (parsed === null || parsed.status !== 1) {
          return {
            ok: false,
            reason: `2captcha submit: ${parsed?.request ?? `HTTP ${response.status}`}`,
          };
        }
        taskId = parsed.request;
      } catch (error) {
        return {
          ok: false,
          reason: `2captcha submit: ${error instanceof Error ? error.message : String(error)}`,
        };
      }

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await sleep(pollMs);
        const poll = new URL(resUrl);
        poll.searchParams.set("key", apiKey);
        poll.searchParams.set("action", "get");
        poll.searchParams.set("id", taskId);
        poll.searchParams.set("json", "1");
        try {
          const response = await fetchImpl(poll.toString());
          const parsed = parseResponse(await response.json().catch(() => null));
          if (parsed === null) {
            return { ok: false, reason: `2captcha poll: HTTP ${response.status}` };
          }
          if (parsed.status === 1) {
            return parsed.request.length > 0
              ? { ok: true, token: parsed.request }
              : { ok: false, reason: "2captcha: пустой токен" };
          }
          // status=0 + request=CAPCHA_NOT_READY — ждём дальше; прочее — ошибка.
          if (parsed.request !== "CAPCHA_NOT_READY") {
            return { ok: false, reason: `2captcha: ${parsed.request}` };
          }
        } catch (error) {
          return {
            ok: false,
            reason: `2captcha poll: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      return { ok: false, reason: "2captcha: таймаут ожидания решения" };
    },
  };
}

/**
 * Детект sitekey SmartCaptcha на странице. Виджет либо контейнер с
 * `data-sitekey`, либо iframe `smartcaptcha` с `sitekey` в src.
 */
export async function detectSmartCaptchaSitekey(
  evaluatePage: <T>(expression: string) => Promise<T>,
): Promise<string | null> {
  return evaluatePage<string | null>(
    `(() => {
      const byAttr = document.querySelector('[data-sitekey]');
      if (byAttr && byAttr.getAttribute('data-sitekey')) return byAttr.getAttribute('data-sitekey');
      const iframe = document.querySelector('iframe[src*="smartcaptcha" i], iframe[src*="captcha-api.yandex"] i]');
      if (iframe) {
        const src = iframe.getAttribute('src') || '';
        const match = /[?&]sitekey=([^&]+)/.exec(src);
        if (match) return decodeURIComponent(match[1]);
      }
      const html = document.documentElement ? document.documentElement.innerHTML : '';
      const inline = /sitekey["'\\s:=]+([A-Za-z0-9_-]{8,})/.exec(html);
      return inline ? inline[1] : null;
    })()`,
  ).catch(() => null);
}

/** Инжекция токена в hidden-поле `smart-token` и dispatch событий. */
export async function injectSmartCaptchaToken(
  evaluatePage: <T>(expression: string) => Promise<T>,
  token: string,
): Promise<boolean> {
  return evaluatePage<boolean>(
    `(() => {
      const fields = Array.from(document.querySelectorAll('input[name="smart-token"], textarea[name="smart-token"], [name="smart-token"]'));
      if (fields.length === 0) return false;
      for (const field of fields) {
        field.value = ${JSON.stringify(token)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    })()`,
  ).catch(() => false);
}
