import { describe, expect, it } from "vitest";
import { psiCheck } from "./google";
import { gscSites, gscQueries } from "./google";
import { wordstatFrequency, webmasterDaily, webmasterHosts, webmasterIndexing, webmasterLinks, webmasterQueries, webmasterRegions, metrikaGoals, metrikaReferrers, metrikaSummary, metrikaTrafficSources } from "./yandex-cloud";
import type { FetchResponse, FetchLike } from "./http";

/**
 * Юнит-тесты интеграций на мок-fetch (без сети).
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

function mockFetch(respond: () => unknown, status = 200): FetchLike {
  return async () => jsonResponse(respond(), status);
}

describe("psiCheck", () => {
  it("возвращает оценки и лабораторные метрики", async () => {
    const fetchImpl = mockFetch(() => ({
      id: "https://example.com/",
      lighthouseResult: {
        categories: {
          performance: { score: 0.85 },
          seo: { score: 0.9 },
          accessibility: { score: 0.7 },
          "best-practices": { score: 0.8 },
        },
        audits: {
          "largest-contentful-paint": { numericValue: 2200 },
          "cumulative-layout-shift": { numericValue: 0.123 },
          "total-blocking-time": { numericValue: 150 },
        },
      },
      loadingExperience: {},
    }));

    const result = await psiCheck({ url: "https://example.com/", apiKey: "k", fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("psi");
    const data = result.data as {
      scores: { performance: number | null };
      lab: { lcpMs: number | null; cls: number | null; tbtMs: number | null };
    };
    expect(data.scores.performance).toBe(85);
    expect(data.lab.lcpMs).toBeCloseTo(2200, 0);
    expect(data.lab.cls).toBeCloseTo(0.123, 2);
    expect(data.lab.tbtMs).toBe(150);
  });

  it("отказывает без apiKey (PSI дал бы 403)", async () => {
    const result = await psiCheck({ url: "https://example.com/" });
    expect(result.ok).toBe(false);
  });
});

describe("gscSites / gscQueries", () => {
  it("gscSites: список сайтов", async () => {
    const fetchImpl = mockFetch(() => ({
      siteEntry: [{ siteUrl: "https://example.com/", permissionLevel: "siteFullUser" }],
    }));
    const result = await gscSites({ token: "t", fetchImpl });
    expect(result.ok).toBe(true);
  });

  it("gscQueries: топ запросов", async () => {
    const fetchImpl = mockFetch(() => ({
      rows: [{ keys: ["seo"], clicks: 10, impressions: 100, ctr: 0.1, position: 3.2 }],
    }));
    const result = await gscQueries({
      token: "t",
      siteUrl: "https://example.com/",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect((result.data as { queries: unknown[] }).queries).toHaveLength(1);
  });

  it("gscQueries: некорректная дата → отказ", async () => {
    const result = await gscQueries({
      token: "t",
      siteUrl: "https://example.com/",
      startDate: "bad-date",
      endDate: "2026-01-31",
    });
    expect(result.ok).toBe(false);
  });
});

describe("metrikaReferrers", () => {
  it("запрашивает ym:s:referer и разбирает строки", async () => {
    let requested = "";
    const fetchImpl: FetchLike = async (url) => {
      requested = String(url);
      return jsonResponse({
        data: [
          { dimensions: [{ name: "https://chatgpt.com/c/1" }], metrics: [10, 8] },
          { dimensions: [{ name: "https://perplexity.ai/search" }], metrics: [5, 5] },
          { dimensions: [{ name: null }], metrics: [1, 1] },
        ],
      });
    };
    const result = await metrikaReferrers({
      token: "t",
      counterId: "123",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data).toEqual([
      { referer: "https://chatgpt.com/c/1", visits: 10, users: 8 },
      { referer: "https://perplexity.ai/search", visits: 5, users: 5 },
    ]);
    expect(requested).toContain("api-metrika.yandex.net/stat/v1/data");
    expect(requested).toContain("dimensions=ym%3As%3Areferer");
    expect(requested).toContain("ids=123");
  });

  it("некорректная дата и HTTP-ошибка → честный отказ", async () => {
    const bad = await metrikaReferrers({
      token: "t",
      counterId: "1",
      startDate: "bad",
      endDate: "2026-12-07",
    });
    expect(bad.ok).toBe(false);

    const failed = await metrikaReferrers({
      token: "t",
      counterId: "1",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      fetchImpl: async () => jsonResponse({}, 500),
    });
    expect(failed.ok).toBe(false);
  });
});

describe("wordstatFrequency", () => {
  it("частотность фраз через Search API v2", async () => {
    const fetchImpl = mockFetch(() => ({
      phrases: [{ phrase: "seo аудит", frequency: 1234 }],
    }));
    const result = await wordstatFrequency({
      apiKey: "k",
      folderId: "f",
      phrases: ["seo аудит"],
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect((result.data as { phrases: { phrase: string; frequency: number }[] }).phrases[0]).toMatchObject({
      phrase: "seo аудит",
      frequency: 1234,
    });
  });

  it("без phrases → отказ", async () => {
    const result = await wordstatFrequency({ apiKey: "k", folderId: "f", phrases: [] });
    expect(result.ok).toBe(false);
  });
});

describe("webmasterHosts", () => {
  it("список хостов: два запроса (user_id + hosts)", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      if (url.includes("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({ hosts: [{ host_id: "h1", unicode_host_url: "https://example.com/", verified: true }] });
    };
    const result = await webmasterHosts({ token: "t", fetchImpl });
    expect(result.ok).toBe(true);
    expect(calls.filter((u) => u.includes("hosts"))).toHaveLength(1);
  });
});

describe("webmasterQueries", () => {
  it("популярные запросы: query_indicator повторяется, парсинг и сортировка", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({ count: 1, queries: [{ query_id: "q1", query_text: "перепелиное яйцо", indicators: { TOTAL_SHOWS: 100, TOTAL_CLICKS: 5, AVG_SHOW_POSITION: 3, AVG_CLICK_POSITION: 2 } }] });
    };
    const result = await webmasterQueries({ token: "t", hostId: "https:example.ru:443", startDate: "2026-11-01", endDate: "2026-11-28", limit: 10, fetchImpl });
    expect(result.ok).toBe(true);
    const url = calls.find((u) => u.includes("/search-queries/popular")) ?? "";
    expect(url).toContain("order_by=TOTAL_SHOWS");
    expect(url.match(/query_indicator=/g)?.length).toBe(4);
    const data = result.data as { queries: Array<{ query: string; impressions: number; clicks: number; ctr: number }> };
    expect(data.queries[0]).toMatchObject({ query: "перепелиное яйцо", impressions: 100, clicks: 5, ctr: 0.05 });
  });
});

describe("webmasterDaily", () => {
  it("all/history → дневные показы/клики/позиция, CTR считается", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({ indicators: { TOTAL_SHOWS: [{ date: "2026-11-28T00:00:00.000+03:00", value: 100 }], TOTAL_CLICKS: [{ date: "2026-11-28T00:00:00.000+03:00", value: 5 }], AVG_SHOW_POSITION: [{ date: "2026-11-28T00:00:00.000+03:00", value: 3 }] } });
    };
    const result = await webmasterDaily({ token: "t", hostId: "https:example.ru:443", startDate: "2026-11-01", endDate: "2026-11-28", fetchImpl });
    expect(result.ok).toBe(true);
    const data = result.data as { rows: Array<{ date: string; impressions: number; clicks: number; ctr: number | null; avgPosition: number | null }> };
    expect(data.rows[0]).toEqual({ date: "2026-11-28", impressions: 100, clicks: 5, ctr: 0.05, avgPosition: 3 });
  });
});

describe("webmasterIndexing", () => {
  it("читает историю страниц в поиске из search-urls/in-search/history", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({
        history: [
          { date: "2026-11-13T10:00:00.000+03:00", value: 284 },
          { date: "2026-11-22T10:00:00.000+03:00", value: 280 },
        ],
      });
    };
    const result = await webmasterIndexing({ token: "t", hostId: "https:example.test:443", fetchImpl });
    expect(result.ok).toBe(true);
    expect(calls.some((url) => url.includes("/search-urls/in-search/history"))).toBe(true);
    const data = result.data as {
      points: Array<{ date: string; searchablePages: number; excludedPages: number | null }>;
      latest: { searchablePages: number } | null;
      trend: string;
      change: number;
    };
    expect(data.points).toHaveLength(2);
    expect(data.points[0]).toEqual({ date: "2026-11-13", searchablePages: 284, excludedPages: null });
    expect(data.latest?.searchablePages).toBe(280);
    expect(data.trend).toBe("down");
    expect(data.change).toBe(-4);
  });
});

describe("webmasterLinks", () => {
  it("внешние ссылки: samples-эндпоинт, парсинг и total", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      if (url.endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({
        count: 2,
        links: [
          {
            source_url: "https://donor.test/page/",
            destination_url: "https://example.test/",
            discovery_date: "2026-11-01T00:00:00",
            source_last_access_date: "2026-11-20",
          },
          { source_url: "https://donor2.test/", destination_url: "https://example.test/pricing/" },
        ],
      });
    };
    const result = await webmasterLinks({ token: "t", hostId: "https:example.test:443", limit: 10, fetchImpl });
    expect(result.ok).toBe(true);
    const samplesCall = calls.find((u) => u.includes("/links/external/samples"));
    expect(samplesCall).toBeTruthy();
    expect(samplesCall).toContain("limit=10");
    expect(samplesCall).toContain("offset=0");
    const data = result.data as { total: number | null; links: Array<{ sourceUrl: string; discoveryDate: string; lastAccessDate: string | null }> };
    expect(data.total).toBe(2);
    expect(data.links).toHaveLength(2);
    expect(data.links[0]).toMatchObject({
      sourceUrl: "https://donor.test/page/",
      discoveryDate: "2026-11-01",
      lastAccessDate: "2026-11-20",
    });
    expect(data.links[1]?.discoveryDate).toBe("");
    expect(data.links[1]?.lastAccessDate).toBeNull();
  });

  it("ошибка API возвращается как отказ без выброса", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return { ok: false, status: 403, text: async () => "", json: async () => ({}) };
    };
    const result = await webmasterLinks({ token: "t", hostId: "https:example.test:443", fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("403");
  });
});

describe("webmasterRegions", () => {
  it("справочник регионов хоста: /pro/regions, парсинг id/name", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      if (url.endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({
        regions: [
          { id: 213, name: "Москва и область" },
          { id: 1, name: "Санкт-Петербург и область" },
        ],
      });
    };
    const result = await webmasterRegions({ token: "t", hostId: "https:example.test:443", fetchImpl });
    expect(result.ok).toBe(true);
    const regionsCall = calls.find((u) => u.includes("/pro/regions"));
    expect(regionsCall).toBeTruthy();
    const data = result.data as { regions: Array<{ id: number; name: string }> };
    expect(data.regions).toEqual([
      { id: 213, name: "Москва и область" },
      { id: 1, name: "Санкт-Петербург и область" },
    ]);
  });

  it("403 LIMITS_EXCEEDED (нет PRO) — отказ с пометкой PRO", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return {
        ok: false,
        status: 403,
        text: async () => "",
        json: async () => ({ code: "LIMITS_EXCEEDED", message: "PRO feature limits exceeded" }),
      };
    };
    const result = await webmasterRegions({ token: "t", hostId: "https:example.test:443", fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("PRO");
  });

  it("пустой список регионов — ok с пустым массивом", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/user/")) return jsonResponse({ user_id: 42 });
      return jsonResponse({ regions: [] });
    };
    const result = await webmasterRegions({ token: "t", hostId: "https:example.test:443", fetchImpl });
    expect(result.ok).toBe(true);
    expect((result.data as { regions: unknown[] }).regions).toEqual([]);
  });
});

describe("metrikaSummary", () => {
  it("сводные показатели из totals", async () => {
    const fetchImpl = mockFetch(() => ({
      totals: [[100, 50, 200]],
    }));
    const result = await metrikaSummary({
      token: "t",
      counterId: "123",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    const data = result.data as { visits: number; users: number; pageviews: number };
    expect(data).toMatchObject({ visits: 100, users: 50, pageviews: 200 });
  });
});

describe("metrikaTrafficSources", () => {
  it("uses the documented trafficSource dimension", async () => {
    let requested = "";
    const fetchImpl: FetchLike = async (input) => {
      requested = String(input);
      return jsonResponse({ data: [{ dimensions: [{ name: "organic" }], metrics: [10, 8, 20] }] });
    };
    const result = await metrikaTrafficSources({
      token: "t", counterId: "123", startDate: "2026-01-01", endDate: "2026-01-31", fetchImpl,
    });

    expect(result.ok).toBe(true);
    expect(new URL(requested).searchParams.get("dimensions")).toBe("ym:s:trafficSource");
  });
});

describe("metrikaGoals", () => {
  it("loads goal ids and requests parameterized visits/conversion metrics", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/management/v1/counter/123/goals")) {
        return jsonResponse({ goals: [{ id: 7, name: "Заявка" }] });
      }
      return jsonResponse({ totals: [[12, 4.5]] });
    };
    const result = await metrikaGoals({
      token: "t", counterId: "123", startDate: "2026-01-01", endDate: "2026-01-31", fetchImpl,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data).toMatchObject({
      goals: [{ goalId: "7", goalName: "Заявка", visits: 12, conversionRate: 4.5 }],
    });
    const metrics = new URL(urls[1]!).searchParams.get("metrics") ?? "";
    expect(metrics).toContain("ym:s:goal7visits");
    expect(metrics).toContain("ym:s:goal7conversionRate");
  });

  it("batches goals to stay under the 20-metric API limit", async () => {
    let statsCalls = 0;
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("/management/v1/counter/123/goals")) {
        return jsonResponse({ goals: Array.from({ length: 11 }, (_, index) => ({ id: index + 1, name: `Цель ${index + 1}` })) });
      }
      statsCalls += 1;
      const metricCount = (new URL(url).searchParams.get("metrics") ?? "").split(",").length;
      return jsonResponse({ totals: [Array.from({ length: metricCount }, (_, index) => index + 1)] });
    };
    const result = await metrikaGoals({
      token: "t", counterId: "123", startDate: "2026-01-01", endDate: "2026-01-31", fetchImpl,
    });

    expect(result.ok).toBe(true);
    expect(statsCalls).toBe(2);
    if (!result.ok) throw new Error("unreachable");
    expect((result.data as { goals: unknown[] }).goals).toHaveLength(11);
  });
});
