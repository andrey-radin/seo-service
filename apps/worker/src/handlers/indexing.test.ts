import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FetchLike, FetchResponse } from "@seo/integrations";
import type { SerpFixtureMap } from "@seo/serp";
import { createMemoryStore, createTestContext } from "./test-support";
import { createGscTokenProvider } from "../gsc-auth";
import {
  INDEX_LIMITS,
  checkViaSerpSite,
  createIndexingHandler,
  isOwnUrl,
  prepareIndexUrls,
  type IndexCheckReport,
  type IndexSubmitReport,
} from "./indexing";

/** F-T2-05: проверка и отправка индексации без сети (mock fetch + фикстуры SERP). */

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

interface Call {
  url: string;
  init?: RequestInit;
}

/** Роутер мок-fetch: каждый тест описывает только нужные ответы. */
function mockFetch(route: (call: Call) => FetchResponse): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Call = { url, ...(init ? { init } : {}) };
    calls.push(call);
    return route(call);
  };
  return { fetchImpl, calls };
}

const GSC_OK = (verdict: string) =>
  jsonResponse({ inspectionResult: { indexStatusResult: { verdict } } });

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: randomUUID(),
    urls: ["https://example.com/a"],
    source: "gsc_inspection",
    ...overrides,
  };
}

function checkReport(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): IndexCheckReport {
  const report = state.manifests.get(runId)?.indexCheck;
  if (!report) throw new Error("manifest.indexCheck пуст");
  return report as IndexCheckReport;
}

function submitReport(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): IndexSubmitReport {
  const report = state.manifests.get(runId)?.indexSubmit;
  if (!report) throw new Error("manifest.indexSubmit пуст");
  return report as IndexSubmitReport;
}

function storeWithDomain(domain = "example.com") {
  const memory = createMemoryStore();
  const projectId = randomUUID();
  memory.state.projectDomains.set(projectId, domain);
  return { ...memory, projectId };
}

describe("prepareIndexUrls", () => {
  it("дедуп по urlDedupKey, фрагмент срезается, мусор — в invalid с причиной", () => {
    const prepared = prepareIndexUrls(
      [
        "https://example.com/a#top",
        "https://example.com/a",
        "https://example.com/b?utm_source=x",
        "ftp://example.com/c",
        "  ",
        "не-url",
        42,
      ],
      100,
    );
    expect(prepared.valid).toEqual(["https://example.com/a", "https://example.com/b"]);
    expect(prepared.invalid.map((entry) => entry.reason)).toEqual([
      "нужен http(s)-URL",
      "пустая строка",
      "нужен http(s)-URL",
    ]);
  });

  it("не молчит про превышение лимита", () => {
    const prepared = prepareIndexUrls(
      ["https://example.com/1", "https://example.com/2", "https://example.com/3"],
      2,
    );
    expect(prepared.valid).toHaveLength(2);
    expect(prepared.invalid[0]?.reason).toContain("лимит 2");
  });
});

describe("isOwnUrl", () => {
  it("поддомены и IDN сравниваются по registrable domain", () => {
    expect(isOwnUrl("https://www.example.com/a", "example.com")).toBe(true);
    expect(isOwnUrl("https://sub.example.com/a", "www.example.com")).toBe(true);
    expect(isOwnUrl("https://example.com/a", "other.com")).toBe(false);
    expect(isOwnUrl("https://example.com/a", null)).toBe(false);
  });
});

describe("index_check: gsc_inspection", () => {
  it("свои URL проверяются через GSC, чужие — no_rights без запроса", async () => {
    const { store, state, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => GSC_OK("PASS"));
    const handler = createIndexingHandler(store, {
      gsc: { accessToken: "tok", siteUrl: "sc-domain:example.com" },
      fetchImpl,
    });
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({
        projectId,
        urls: ["https://example.com/a", "https://other.test/b"],
      }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.indexed).toBe(1);
    expect(report.unknown).toBe(1);
    expect(report.approximate).toBe(false);
    expect(report.rows.find((row) => row.url.includes("other.test"))?.error).toContain("no_rights");
    // Чужой URL не тратит квоту GSC.
    expect(calls).toHaveLength(1);
    // В БД — обе строки: и подтверждённая, и честный unknown по чужому домену.
    expect(state.indexChecks).toHaveLength(2);
    expect(state.indexChecks.map((row) => row.status).sort()).toEqual(["indexed", "unknown"]);
  });

  it("FAIL → not_indexed, а не «нет данных»", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {
      gsc: { accessToken: "tok", siteUrl: "sc-domain:example.com" },
      fetchImpl: mockFetch(() => GSC_OK("FAIL")).fetchImpl,
    });
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.notIndexed).toBe(1);
    expect(report.rows[0]?.status).toBe("not_indexed");
  });

  it("без токена — no_rights, а не пустой успех", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId }),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(state.manifests.get(ctx.job.runId)?.indexCheck).toBeUndefined();
  });

  it("истёкший access-токен обновляется по refresh, проверка повторяется", async () => {
    const { store, state, projectId } = storeWithDomain();
    const auth: string[] = [];
    const { fetchImpl, calls } = mockFetch((call) => {
      if (call.url.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "fresh", expires_in: 3600 });
      }
      const headers = (call.init?.headers ?? {}) as Record<string, string>;
      const value = headers.authorization ?? headers.Authorization ?? "";
      auth.push(value);
      if (value === "Bearer stale") return textResponse('{"error":"invalid_credentials"}', 401);
      return GSC_OK("PASS");
    });
    const provider = createGscTokenProvider(
      {
        GSC_ACCESS_TOKEN: "stale",
        GSC_REFRESH_TOKEN: "refresh-1",
        GOOGLE_OAUTH_CLIENT_ID: "cid",
        GOOGLE_OAUTH_CLIENT_SECRET: "csecret",
      },
      { fetchImpl, now: () => 1_000_000 },
    );
    const handler = createIndexingHandler(store, {
      gsc: { siteUrl: "sc-domain:example.com" },
      gscTokenProvider: provider,
      fetchImpl,
    });
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.indexed).toBe(1);
    expect(auth).toEqual(["Bearer stale", "Bearer fresh"]);
    expect(calls.some((call) => call.url.includes("oauth2.googleapis.com/token"))).toBe(true);
  });

  it("неудачный refresh — no_rights с причиной", async () => {
    const { store, projectId } = storeWithDomain();
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ error: "invalid_grant", error_description: "revoked" }, 400),
    );
    const provider = createGscTokenProvider(
      {
        GSC_REFRESH_TOKEN: "bad",
        GOOGLE_OAUTH_CLIENT_ID: "cid",
        GOOGLE_OAUTH_CLIENT_SECRET: "csecret",
      },
      { fetchImpl },
    );
    const handler = createIndexingHandler(store, {
      gsc: { siteUrl: "sc-domain:example.com" },
      gscTokenProvider: provider,
      fetchImpl,
    });
    const { ctx } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId }),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({
      code: "no_rights",
      detail: expect.stringContaining("invalid_grant"),
    });
  });
});

describe("index_check: webmaster", () => {
  it("не выдумывает статус URL: все строки unknown с пояснением", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId, source: "webmaster" }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.unknown).toBe(1);
    expect(report.rows[0]?.status).toBe("unknown");
    expect(report.rows[0]?.error).toContain("не отдаёт статус");
    expect(report.notes.join(" ")).toContain("агрегаты");
  });
});

describe("index_check: serp_site", () => {
  const fixtures: SerpFixtureMap = {
    "yandex|213|desktop|site:https://example.com/found": {
      organic: [{ url: "https://example.com/found", title: "Наша страница" }],
    },
    "yandex|213|desktop|site:https://example.com/missing": {
      organic: [{ url: "https://example.com/other", title: "Другая страница" }],
    },
  };

  it("найденный URL — indexed с пометкой approximate; отсутствие — unknown", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, { serp: { fixtures } });
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({
        projectId,
        source: "serp_site",
        urls: ["https://example.com/found", "https://example.com/missing"],
      }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.approximate).toBe(true);
    expect(report.indexed).toBe(1);
    expect(report.notIndexed).toBe(0);
    expect(report.unknown).toBe(1);
    const missing = report.rows.find((row) => row.url.endsWith("/missing"));
    expect(missing?.status).toBe("unknown");
    expect(missing?.detail).toContain("не доказывает");
    expect(report.notes.join(" ")).toContain("site:");
  });

  it("недоступная выдача — unknown с ошибкой, а не not_indexed", async () => {
    const { store, projectId } = storeWithDomain();
    const { ctx } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({
        projectId,
        source: "serp_site",
        urls: ["https://example.com/unknown-fixture"],
      }),
    });

    const result = await checkViaSerpSite(ctx, store, "https://example.com/unknown-fixture", {
      fixtures,
    });
    expect(result.status).toBe("unknown");
    expect(result.error).toContain("source_unavailable");
  });
});

describe("index_submit: indexnow", () => {
  it("key-файл подтверждён → отправка пачкой, submitted", async () => {
    const { store, state, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => textResponse("", 200));
    const handler = createIndexingHandler(store, {
      fetchImpl,
      indexNow: { key: "k-1" },
      keyFileCheck: async (host, key) => ({ ok: true, keyLocation: `https://${host}/${key}.txt` }),
    });
    const { ctx, job } = createTestContext({
      kind: "index_submit",
      payload: {
        projectId,
        urls: ["https://example.com/a", "https://example.com/b"],
        channel: "indexnow",
      },
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = submitReport(state, job.runId);
    expect(report.submitted).toBe(2);
    expect(report.refused).toBe(0);
    expect(report.batches).toBe(1);
    expect(report.keyLocation).toBe("https://example.com/k-1.txt");
    expect(calls[0]?.url).toBe("https://api.indexnow.org/indexnow");
    expect(JSON.parse(String(calls[0]?.init?.body)).urlList).toHaveLength(2);
  });

  it("нет key-файла — честный no_rights, запрос в IndexNow не уходит", async () => {
    const { store, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => textResponse("", 200));
    const handler = createIndexingHandler(store, {
      fetchImpl,
      indexNow: { key: "k-1" },
      keyFileCheck: async (host, key) => ({
        ok: false,
        keyLocation: `https://${host}/${key}.txt`,
        error: "key-файл недоступен: HTTP 404",
      }),
    });
    const { ctx } = createTestContext({
      kind: "index_submit",
      payload: { projectId, urls: ["https://example.com/a"], channel: "indexnow" },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(calls).toHaveLength(0);
  });

  it("чужой домен не отправляется", async () => {
    const { store, state, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => textResponse("", 200));
    const handler = createIndexingHandler(store, {
      fetchImpl,
      indexNow: { key: "k" },
      keyFileCheck: async (host, key) => ({ ok: true, keyLocation: `https://${host}/${key}.txt` }),
    });
    const { ctx, job } = createTestContext({
      kind: "index_submit",
      payload: { projectId, urls: ["https://other.test/a"], channel: "indexnow" },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
    const report = submitReport(state, job.runId);
    expect(report.refused).toBe(1);
    expect(report.rows[0]?.detail).toContain("только для своего домена");
    expect(calls).toHaveLength(0);
  });

  it("422 от IndexNow переводит пачку в failed и не выдаёт успех", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {
      fetchImpl: mockFetch(() => textResponse("", 422)).fetchImpl,
      indexNow: { key: "k" },
      keyFileCheck: async (host, key) => ({ ok: true, keyLocation: `https://${host}/${key}.txt` }),
    });
    const { ctx, job } = createTestContext({
      kind: "index_submit",
      payload: { projectId, urls: ["https://example.com/a"], channel: "indexnow" },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
    const report = submitReport(state, job.runId);
    expect(report.failed).toBe(1);
    expect(report.rows[0]?.detail).toContain("key-файлом");
  });
});

describe("index_submit: webmaster", () => {
  it("квота проверяется до отправки: больше лимита — provider_budget_exhausted", async () => {
    const { store, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ task_id: "t" }));
    const handler = createIndexingHandler(store, {
      fetchImpl,
      webmaster: { accessToken: "t", userId: "1", hostId: "h", dailyQuota: 1 },
    });
    const { ctx } = createTestContext({
      kind: "index_submit",
      payload: {
        projectId,
        urls: ["https://example.com/a", "https://example.com/b"],
        channel: "webmaster",
      },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({
      code: "provider_budget_exhausted",
    });
    expect(calls).toHaveLength(0);
    expect(INDEX_LIMITS.webmasterDailyQuota).toBe(300);
  });

  it("переобход запрошен по каждому URL, task_id в отчёте", async () => {
    const { store, state, projectId } = storeWithDomain();
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ task_id: "t-9", quota_remainder: 5 }));
    const handler = createIndexingHandler(store, {
      fetchImpl,
      webmaster: { accessToken: "t", userId: "1", hostId: "h" },
    });
    const { ctx, job } = createTestContext({
      kind: "index_submit",
      payload: { projectId, urls: ["https://example.com/a"], channel: "webmaster" },
    });

    await handler.handle(ctx);
    const report = submitReport(state, job.runId);
    expect(report.submitted).toBe(1);
    expect(report.rows[0]?.detail).toContain("task_id=t-9");
    expect(calls[0]?.url).toContain("/user/1/hosts/h/indexing/recrawl");
  });
});

describe("index_submit: gsc", () => {
  it("Google Indexing API только для jobPosting/livestream — честный отказ", async () => {
    const { store, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx } = createTestContext({
      kind: "index_submit",
      payload: { projectId, urls: ["https://example.com/a"], channel: "gsc" },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({
      code: "no_rights",
      detail: expect.stringContaining("jobPosting"),
    });
  });
});

describe("index_check: лимиты и мусор", () => {
  it("невалидные URL попадают в отчёт с причиной, а не исчезают", async () => {
    const { store, state, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx, job } = createTestContext({
      kind: "index_check",
      method: "cloud",
      payload: payload({ projectId, urls: ["ftp://example.com/a"], source: "webmaster" }),
    });

    await handler.handle(ctx);
    const report = checkReport(state, job.runId);
    expect(report.rows[0]?.error).toContain("нужен http(s)-URL");
    // Мусор не пишется в index_checks: там только реальные URL.
    expect(state.indexChecks).toHaveLength(0);
  });

  it("пустой payload.urls — validation", async () => {
    const { store, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx } = createTestContext({
      kind: "index_check",
      payload: { projectId, urls: [] },
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser-lane честно не реализован", async () => {
    const { store, projectId } = storeWithDomain();
    const handler = createIndexingHandler(store, {});
    const { ctx } = createTestContext({
      kind: "index_check",
      lane: "browser",
      method: "browser",
      payload: payload({ projectId }),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});
