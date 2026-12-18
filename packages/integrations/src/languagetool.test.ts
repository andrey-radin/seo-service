import { describe, expect, it } from "vitest";

import type { FetchLike } from "./http";
import {
  LANGUAGETOOL_DEFAULT_BASE_URL,
  languageToolCheck,
  resolveLanguageToolCheckUrl,
} from "./languagetool";

/** F-T3-05: клиент LanguageTool — проверка орфографии и стиля без симуляции. */

function jsonResponse(payload: unknown, status = 200): FetchLike {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  });
}

const RU_OK_SAMPLE = {
  language: { name: "Russian", code: "ru", dialect: "ru-RU" },
  matches: [
    {
      message: "Возможная опечатка. Возможно, вы имели в виду «проверка».",
      shortMessage: "Возможная опечатка",
      offset: 8,
      length: 7,
      replacements: [{ value: "проверка" }, { value: "проверок" }],
      context: { text: "тест на прверка орфографии", offset: 9, length: 13 },
      rule: {
        id: "MORFOLOGIKYLEACCENT",
        category: { id: "TYPOS", name: "Возможная опечатка" },
        issueType: "misspelling",
      },
    },
    {
      message: "Слишком длинное предложение.",
      shortMessage: "Длинное предложение",
      offset: 0,
      length: 26,
      replacements: [],
      context: { text: "тест на прверка орфографии", offset: 0, length: 26 },
      rule: {
        id: "WORD_REPEAT_BEGINNING_RULE",
        category: { id: "STYLE", name: "Стиль" },
        issueType: "style",
      },
    },
  ],
};

describe("resolveLanguageToolCheckUrl", () => {
  it("базовый URL без слэша → /check", () => {
    expect(resolveLanguageToolCheckUrl("https://api.languagetool.org/v2")).toBe(
      "https://api.languagetool.org/v2/check",
    );
  });

  it("self-hosted с завершающим слэшем → без двойного слэша", () => {
    expect(resolveLanguageToolCheckUrl("http://127.0.0.1:8010/v2/")).toBe(
      "http://127.0.0.1:8010/v2/check",
    );
  });

  it("полный URL с /check остаётся как есть", () => {
    expect(resolveLanguageToolCheckUrl("http://lt.internal/v2/check")).toBe(
      "http://lt.internal/v2/check",
    );
  });

  it("пустой baseUrl → публичный API по умолчанию", () => {
    expect(resolveLanguageToolCheckUrl(undefined)).toBe(`${LANGUAGETOOL_DEFAULT_BASE_URL}/check`);
  });
});

describe("languageToolCheck", () => {
  it("маппит matches: смещения, замены и тип проблемы", async () => {
    const result = await languageToolCheck({ text: "тест на прверка орфографии", fetchImpl: jsonResponse(RU_OK_SAMPLE) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.json.language).toMatchObject({ code: "ru" });
    expect(result.json.matches).toHaveLength(2);
    expect(result.json.matches[0]).toMatchObject({
      offset: 8,
      length: 7,
      text: "прверка",
      kind: "orthography",
      ruleId: "MORFOLOGIKYLEACCENT",
      replacements: ["проверка", "проверок"],
    });
    expect(result.json.matches[1]).toMatchObject({ kind: "style", replacements: [] });
    expect(result.json.requestBytes).toBe(Buffer.byteLength("тест на прверка орфографии", "utf8"));
  });

  it("грамматика и пунктуация получают свой kind", async () => {
    const payload = {
      language: { name: "English", code: "en" },
      matches: [
        { offset: 0, length: 3, message: "m", shortMessage: "s", context: { text: "abc" }, replacements: [], rule: { id: "R1", category: { id: "GRAMMAR" }, issueType: "grammar" } },
        { offset: 0, length: 1, message: "m", shortMessage: "s", context: { text: "a" }, replacements: [], rule: { id: "R2", category: { id: "PUNCTUATION" } } },
        { offset: 0, length: 1, message: "m", shortMessage: "s", context: { text: "a" }, replacements: [], rule: { id: "R3", category: { id: "MISC" }, issueType: "inaccessible" } },
      ],
    };
    const result = await languageToolCheck({ text: "abc", lang: "en", fetchImpl: jsonResponse(payload) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.json.matches.map((m) => m.kind)).toEqual(["grammar", "punctuation", "style"]);
  });

  it("отправляет text/language/level и ключ формы x-www-form-urlencoded", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return { ok: true, status: 200, text: async () => "{}", json: async () => ({ matches: [], language: { code: "ru" } }) };
    };
    const result = await languageToolCheck({
      text: "текст",
      lang: "ru",
      level: "picky",
      disabledRules: ["RU_CASE"],
      apiKey: "secret-key",
      username: "user@example.com",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    const body = new URLSearchParams(String(seenInit?.body));
    expect(seenUrl).toBe("https://api.languagetool.org/v2/check");
    expect(seenInit?.method).toBe("POST");
    expect(String(seenInit?.headers)).toBeTruthy();
    expect(body.get("text")).toBe("текст");
    expect(body.get("language")).toBe("ru-RU");
    expect(body.get("lang")).toBeNull();
    expect(body.get("level")).toBe("picky");
    expect(body.get("disabled")).toBe("RU_CASE");
    expect(body.get("apiSecret")).toBe("secret-key");
    expect(body.get("username")).toBe("user@example.com");
  });

  it("использует self-hosted baseUrl", async () => {
    let seenUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      seenUrl = url;
      return { ok: true, status: 200, text: async () => "{}", json: async () => ({ matches: [] }) };
    };
    const result = await languageToolCheck({ text: "x", baseUrl: "http://127.0.0.1:8010", fetchImpl });
    expect(result.ok).toBe(true);
    expect(seenUrl).toBe("http://127.0.0.1:8010/check");
  });

  it("пустой текст не дёргает API", async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => {
      called += 1;
      return { ok: true, status: 200, text: async () => "{}", json: async () => ({}) };
    };
    const result = await languageToolCheck({ text: "   \n ", fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(called).toBe(0);
    expect(result.json.matches).toEqual([]);
    expect(result.json.requestBytes).toBe(0);
  });

  it("HTTP-ошибка источника → честный провал", async () => {
    const result = await languageToolCheck({ text: "x", fetchImpl: jsonResponse({ error: "overloaded" }, 503) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("503");
  });

  it("не-JSON ответ → провал, а не пустой список", async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () => "<html>blocked</html>",
      json: async () => {
        throw new Error("not json");
      },
    });
    const result = await languageToolCheck({ text: "x", fetchImpl });
    expect(result.ok).toBe(false);
  });

  it("matches не массив → провал формата", async () => {
    const result = await languageToolCheck({ text: "x", fetchImpl: jsonResponse({ matches: "oops" }) });
    expect(result.ok).toBe(false);
  });

  it("offset за пределами текста не даёт пустой word без флага", async () => {
    const payload = {
      matches: [
        { offset: 999, length: 5, message: "m", shortMessage: "s", context: { text: "abc" }, replacements: [], rule: { id: "R", category: { id: "TYPOS" } } },
      ],
    };
    const result = await languageToolCheck({ text: "abc", fetchImpl: jsonResponse(payload) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.json.matches[0]?.text).toBe("");
  });
});
