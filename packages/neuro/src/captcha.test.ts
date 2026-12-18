import { describe, expect, it } from "vitest";
import {
  createTwoCaptchaSolver,
  detectSmartCaptchaSitekey,
  injectSmartCaptchaToken,
} from "./captcha";
import { parseProxyUrl } from "./transport";

const noSleep = () => Promise.resolve();

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createTwoCaptchaSolver (2captcha method=yandex)", () => {
  it("submit → poll CAPCHA_NOT_READY → token", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/in.php")) {
        expect(url).toContain("method=yandex");
        expect(url).toContain("sitekey=SITEKEY");
        expect(url).toContain("pageurl=https%3A%2F%2Fexample.com%2F");
        return jsonResponse({ status: 1, request: "42" });
      }
      // res.php: первый ответ NOT_READY, второй — токен.
      return calls.filter((c) => c.includes("/res.php")).length === 1
        ? jsonResponse({ status: 0, request: "CAPCHA_NOT_READY" })
        : jsonResponse({ status: 1, request: "TOKEN123" });
    }) as typeof fetch;

    const solver = createTwoCaptchaSolver("KEY", { fetchImpl, sleep: noSleep, pollMs: 1 });
    const result = await solver.solveYandexSmart({
      sitekey: "SITEKEY",
      pageUrl: "https://example.com/",
    });
    expect(result).toEqual({ ok: true, token: "TOKEN123" });
  });

  it("ошибка submit → ok:false с причиной", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ status: 0, request: "ERROR_KEY_DOES_NOT_EXIST" })) as typeof fetch;
    const solver = createTwoCaptchaSolver("BAD", { fetchImpl, sleep: noSleep });
    const result = await solver.solveYandexSmart({ sitekey: "k", pageUrl: "https://x/" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("ERROR_KEY_DOES_NOT_EXIST");
  });

  it("не-CAPCHA_NOT_READY ошибка poll → ok:false", async () => {
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/in.php")) return jsonResponse({ status: 1, request: "7" });
      return jsonResponse({ status: 0, request: "ERROR_NO_SLOT_AVAILABLE" });
    }) as typeof fetch;
    const solver = createTwoCaptchaSolver("KEY", { fetchImpl, sleep: noSleep, pollMs: 1 });
    const result = await solver.solveYandexSmart({ sitekey: "k", pageUrl: "https://x/" });
    expect(result.ok).toBe(false);
  });

  it("таймаут ожидания → ok:false", async () => {
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/in.php")) return jsonResponse({ status: 1, request: "9" });
      return jsonResponse({ status: 0, request: "CAPCHA_NOT_READY" });
    }) as typeof fetch;
    const solver = createTwoCaptchaSolver("KEY", {
      fetchImpl,
      sleep: noSleep,
      timeoutMs: 5,
      pollMs: 1,
    });
    const result = await solver.solveYandexSmart({ sitekey: "k", pageUrl: "https://x/" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("таймаут");
  });
});

describe("detectSmartCaptchaSitekey / injectSmartCaptchaToken", () => {
  it("пробрасывает evaluate и возвращает результат", async () => {
    const evaluatePage = async <T>(_expr: string): Promise<T> => "SITEKEY9" as T;
    await expect(detectSmartCaptchaSitekey(evaluatePage)).resolves.toBe("SITEKEY9");
    const okEval = async <T>(_expr: string): Promise<T> => true as T;
    await expect(injectSmartCaptchaToken(okEval, "tok")).resolves.toBe(true);
    const failEval = async <T>(): Promise<T> => {
      throw new Error("no page");
    };
    await expect(detectSmartCaptchaSitekey(failEval)).resolves.toBeNull();
    await expect(injectSmartCaptchaToken(failEval, "tok")).resolves.toBe(false);
  });
});

describe("parseProxyUrl", () => {
  it("http с авторизацией", () => {
    const { proxy, reason } = parseProxyUrl("http://user:p%40ss@proxy.local:8080");
    expect(reason).toBeNull();
    expect(proxy).toEqual({
      server: "http://proxy.local:8080",
      username: "user",
      password: "p@ss",
    });
  });

  it("socks5 и голый host:port", () => {
    expect(parseProxyUrl("socks5://1.2.3.4:1080").proxy?.server).toBe("socks5://1.2.3.4:1080");
    expect(parseProxyUrl("1.2.3.4:3128").proxy?.server).toBe("http://1.2.3.4:3128");
  });

  it("пусто → null без ошибки; мусор → reason", () => {
    expect(parseProxyUrl("").proxy).toBeNull();
    expect(parseProxyUrl(undefined).reason).toBeNull();
    expect(parseProxyUrl("not a url :::").reason).toContain("невалидный");
    expect(parseProxyUrl("ftp://x:21").reason).toContain("схема");
  });
});
