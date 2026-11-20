import { describe, expect, it } from "vitest";
import type { FetchLike, FetchResponse } from "./http";
import {
  inspectGscUrl,
  requestWebmasterRecrawl,
  submitIndexNow,
  verifyIndexNowKeyFile,
} from "./indexing";

/**
 * F-T2-05: транспорт индексации на мок-fetch (без сети). Проверяются только
 * реальные запросы и разбор ответов — решения «можно/нельзя» живут в worker-е.
 */

function jsonResponse(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

function textResponse(body: string, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body;
    },
    async json() {
      throw new Error("не JSON");
    },
  };
}

interface Captured {
  url: string;
  init?: RequestInit;
}

function capture(response: FetchResponse): { fetchImpl: FetchLike; calls: Captured[] } {
  const calls: Captured[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return response;
  };
  return { fetchImpl, calls };
}

describe("inspectGscUrl", () => {
  it("PASS → indexed, деталь берётся из coverageState", async () => {
    const { fetchImpl, calls } = capture(
      jsonResponse({
        inspectionResult: {
          indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" },
        },
      }),
    );
    const outcome = await inspectGscUrl("https://example.com/page", {
      accessToken: "t",
      siteUrl: "sc-domain:example.com",
      fetchImpl,
    });
    expect(outcome).toEqual({
      ok: true,
      inspection: { status: "indexed", detail: "PASS / Submitted and indexed" },
    });
    expect(calls[0]?.url).toBe(
      "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
    );
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      inspectionUrl: "https://example.com/page",
      siteUrl: "sc-domain:example.com",
    });
  });

  it("FAIL → not_indexed, NEUTRAL/пустой verdict → unknown", async () => {
    const fail = await inspectGscUrl("https://example.com/a", {
      accessToken: "t",
      siteUrl: "sc-domain:example.com",
      fetchImpl: capture(
        jsonResponse({ inspectionResult: { indexStatusResult: { verdict: "FAIL" } } }),
      ).fetchImpl,
    });
    expect(fail).toMatchObject({ ok: true, inspection: { status: "not_indexed" } });

    for (const verdict of ["NEUTRAL", "PARTIAL", ""]) {
      const outcome = await inspectGscUrl("https://example.com/a", {
        accessToken: "t",
        siteUrl: "sc-domain:example.com",
        fetchImpl: capture(
          jsonResponse({ inspectionResult: { indexStatusResult: { verdict } } }),
        ).fetchImpl,
      });
      expect(outcome).toMatchObject({ ok: true, inspection: { status: "unknown" } });
    }
  });

  it("ответ без indexStatusResult — unknown, а не «в индексе»", async () => {
    const outcome = await inspectGscUrl("https://example.com/a", {
      accessToken: "t",
      siteUrl: "sc-domain:example.com",
      fetchImpl: capture(jsonResponse({})).fetchImpl,
    });
    expect(outcome).toMatchObject({ ok: true, inspection: { status: "unknown" } });
  });

  it("HTTP-ошибка возвращается как error", async () => {
    const outcome = await inspectGscUrl("https://example.com/a", {
      accessToken: "t",
      siteUrl: "sc-domain:example.com",
      fetchImpl: capture(jsonResponse({ error: "denied" }, 403)).fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error).toContain("HTTP 403");
  });
});

describe("requestWebmasterRecrawl", () => {
  it("строит URL из user/host id и передаёт OAuth-токен", async () => {
    const { fetchImpl, calls } = capture(jsonResponse({ task_id: "t-1", quota_remainder: 12 }));
    const outcome = await requestWebmasterRecrawl("https://example.com/page", {
      accessToken: "tok",
      userId: "42",
      hostId: "https:example.com:8080",
      fetchImpl,
    });
    expect(outcome).toEqual({ ok: true, taskId: "t-1", quotaRemainder: 12, dailyQuota: null });
    expect(calls[0]?.url).toBe(
      "https://api.webmaster.yandex.net/v4/user/42/hosts/https%3Aexample.com%3A8080/indexing/recrawl",
    );
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("OAuth tok");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      url: "https://example.com/page",
    });
  });

  it("ошибка API не выдаётся за успех", async () => {
    const outcome = await requestWebmasterRecrawl("https://example.com/page", {
      accessToken: "tok",
      userId: "42",
      hostId: "h",
      fetchImpl: capture(jsonResponse({ error_message: "quota" }, 429)).fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error).toContain("HTTP 429");
  });
});

describe("submitIndexNow", () => {
  it("отправляет host/key/keyLocation/urlList и принимает 202", async () => {
    const { fetchImpl, calls } = capture(textResponse("", 202));
    const outcome = await submitIndexNow(
      "example.com",
      ["https://example.com/a", "https://example.com/b"],
      { key: "abc", fetchImpl },
    );
    expect(outcome).toMatchObject({ ok: true, status: 202 });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({
      host: "example.com",
      key: "abc",
      keyLocation: "https://example.com/abc.txt",
      urlList: ["https://example.com/a", "https://example.com/b"],
    });
  });

  it("422 объясняется как несовпадение ключа/хоста", async () => {
    const outcome = await submitIndexNow("example.com", ["https://example.com/a"], {
      key: "abc",
      fetchImpl: capture(textResponse("", 422)).fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.status).toBe(422);
    expect(outcome.error).toContain("key-файлом");
  });

  it("сетевая ошибка не роняет прогон", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("ECONNRESET");
    };
    const outcome = await submitIndexNow("example.com", ["https://example.com/a"], {
      key: "abc",
      fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error).toContain("ECONNRESET");
  });
});

describe("verifyIndexNowKeyFile", () => {
  it("key-файл на домене с совпадающим содержимым — ок", async () => {
    const { fetchImpl, calls } = capture(textResponse("  abc-123 \n"));
    const outcome = await verifyIndexNowKeyFile("example.com", "abc-123", { fetchImpl });
    expect(outcome).toEqual({ ok: true, keyLocation: "https://example.com/abc-123.txt" });
    expect(calls[0]?.url).toBe("https://example.com/abc-123.txt");
  });

  it("404 и несовпадение содержимого — честный отказ", async () => {
    const missing = await verifyIndexNowKeyFile("example.com", "k", {
      fetchImpl: capture(textResponse("not found", 404)).fetchImpl,
    });
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unreachable");
    expect(missing.error).toContain("HTTP 404");

    const wrong = await verifyIndexNowKeyFile("example.com", "k", {
      fetchImpl: capture(textResponse("другой-ключ")).fetchImpl,
    });
    expect(wrong.ok).toBe(false);
    if (wrong.ok) throw new Error("unreachable");
    expect(wrong.error).toContain("не совпало");
  });
});
