import { describe, expect, it } from "vitest";
import type { SerpFixtureMap } from "@seo/serp";
import {
  QUERY_ANALYSIS_LIMITS,
  createQueryAnalysisHandler,
  type QueryAnalysisReport,
} from "./query-analysis";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-09: анализ спроса на фикстурах, без сети. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SET = "33333333-3333-4333-8333-333333333333";

function organic(urls: readonly string[], title = "Результат") {
  return urls.map((url) => ({ url, title }));
}

function fixturesFor(entries: Record<string, readonly string[]>): SerpFixtureMap {
  return Object.fromEntries(
    Object.entries(entries).map(([key, urls]) => [key, { organic: organic(urls) }]),
  );
}

function seedKeywords(
  state: MemoryStoreState,
  phrases: readonly string[],
  projectId = PROJECT,
): void {
  state.keywordRows.push(
    ...phrases.map((phrase, index) => ({
      keywordId: `kw-${index + 1}`,
      setId: SET,
      projectId,
      phrase,
      region: null,
      engine: null,
      deviceDefault: null,
    })),
  );
}

function reportOf(state: MemoryStoreState, runId: string): QueryAnalysisReport {
  const report = state.manifests.get(runId)?.queryAnalysis;
  if (!report) throw new Error("manifest.queryAnalysis пуст");
  return report as QueryAnalysisReport;
}

function context(payload: Record<string, unknown> = {}) {
  return createTestContext({
    kind: "query_analysis",
    lane: "service",
    payload: {
      projectId: PROJECT,
      phrases: ["пластиковые окна", "купить окна"],
      region: "213",
      device: "desktop",
      engine: "yandex",
      ...payload,
    },
  });
}

describe("query_analysis: метрики", () => {
  it("считает интент, коммерциализацию и гео-метрики по двум регионам", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": [
        "https://a.test/1",
        "https://a.test/2",
        "https://a.test/3",
        "https://a.test/4",
      ],
      "yandex|2|desktop|пластиковые окна": ["https://a.test/1", "https://b.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
      "yandex|2|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ compareRegion: "2", keywordSetId: SET });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(result?.completeness).toBe(1);
    expect(report.phrases).toBe(2);
    expect(report.analysed).toBe(2);
    expect(report.unavailable).toBe(0);

    const windows = report.rows.find((row) => row.phrase === "пластиковые окна");
    expect(windows?.intent).toBe("unknown");
    // 1 пересечение из 4 (короткая выдача) → локальный уровень.
    expect(windows?.overlap).toBe(0.25);
    expect(windows?.localization).toBe("local");
    expect(windows?.competitionLevel).toBe("low");

    const buy = report.rows.find((row) => row.phrase === "купить окна");
    expect(buy?.intent).toBe("transactional");
    expect(buy?.overlap).toBe(1);
    expect(buy?.localization).toBe("federal");
    expect(buy?.competition).toBe(100);
    expect(buy?.geoDependence).toBe(0);

    // query_metrics: по строке на фразу в основном регионе.
    expect(report.persisted).toBe(2);
    expect(memory.state.queryMetrics).toHaveLength(2);
    const buyMetric = memory.state.queryMetrics.find((row) => row.keywordId === "kw-2");
    expect(buyMetric).toMatchObject({
      region: "213",
      intent: "transactional",
      competition: 100,
      localization: "federal",
    });
  });

  it("без compareRegion гео-метрики остаются null, причина — в notes", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(report.compareRegion).toBeNull();
    expect(report.rows.every((row) => row.geoDependence === null)).toBe(true);
    expect(report.rows.every((row) => row.localization === null)).toBe(true);
    expect(report.notes.join(" ")).toContain("compareRegion не задан");
    // Интент и коммерциализация при этом считаются.
    expect(report.rows[0]?.intent).toBe("unknown");
    expect(report.rows[0]?.commerciality).not.toBeUndefined();
  });

  it("коммерциализация берётся из основного региона, а не усредняется", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures: SerpFixtureMap = {
      // Основной регион: 1 коммерческий сниппет из 1 и 3 блока рекламы.
      "yandex|213|desktop|пластиковые окна": {
        organic: [{ url: "https://a.test/1", title: "Купить окна", snippet: "Цена" }],
        features: { ads: 3 },
      },
      // Второй регион: всё «информационное», без рекламы.
      "yandex|2|desktop|пластиковые окна": {
        organic: [{ url: "https://b.test/1", title: "История архитектуры" }],
        features: { ads: 0 },
      },
      "yandex|213|desktop|купить окна": { organic: organic(["https://shop.test/1"]) },
      "yandex|2|desktop|купить окна": { organic: organic(["https://shop.test/1"]) },
    };
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ compareRegion: "2", keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    const windows = report.rows.find((row) => row.phrase === "пластиковые окна");
    // 0.6*1 + 0.4*1 = 1 → 100, а не среднее с «нулевым» вторым регионом.
    expect(windows?.commerciality).toBe(100);
    expect(windows?.commercialShare).toBe(1);
  });

  it("частоты Wordstat подставляются из кэша", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    memory.state.wordstatFrequencies = [
      {
        phrase: "Пластиковые окна",
        region: "213",
        freqType: "exact",
        shows: 12_000,
        collectedAt: new Date("2026-11-01"),
      },
    ];
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.rows[0]?.frequency).toBe(12_000);
    expect(report.rows[1]?.frequency).toBeNull();
  });

  it("тематический словарь строится по TOP обоих регионов", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures: SerpFixtureMap = {
      "yandex|213|desktop|пластиковые окна": {
        organic: [{ url: "https://a.test/1", title: "Монтаж окон" }],
      },
      "yandex|2|desktop|пластиковые окна": {
        organic: [{ url: "https://b.test/1", title: "Монтаж профиля" }],
      },
      "yandex|213|desktop|купить окна": {
        organic: [{ url: "https://shop.test/1", title: "Купить окна" }],
      },
      "yandex|2|desktop|купить окна": {
        organic: [{ url: "https://shop.test/2", title: "Купить окна" }],
      },
    };
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ compareRegion: "2", keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    const windows = report.rows[0];
    expect(windows?.themeWords.some((word) => word.lemma === "монтаж")).toBe(true);
  });
});

describe("query_analysis: деградация", () => {
  it("фраза без выдачи → метрики null, completeness падает", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures: SerpFixtureMap = {
      "yandex|213|desktop|пластиковые окна": { organic: organic(["https://a.test/1"]) },
      "yandex|213|desktop|купить окна": {
        failure: { reason: "captcha", error: "капча" },
      },
    };
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ keywordSetId: SET });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(result?.completeness).toBe(0.5);
    expect(report.unavailable).toBe(1);
    expect(report.analysed).toBe(1);
    expect(report.notes.join(" ")).toContain("выдача недоступна по 1 из 2 фраз");
    const failed = report.rows.find((row) => row.phrase === "купить окна");
    expect(failed?.commerciality).toBeNull();
    expect(failed?.regions[0]).toMatchObject({ region: "213", status: "unavailable" });
  });

  it("выдача недоступна по всем фразам → source_unavailable", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures: SerpFixtureMap = {
      "yandex|213|desktop|пластиковые окна": {
        failure: { reason: "rate_limited", error: "квота" },
      },
      "yandex|213|desktop|купить окна": {
        failure: { reason: "rate_limited", error: "квота" },
      },
    };
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ keywordSetId: SET });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
    expect(memory.state.manifests.get(job.runId)?.queryAnalysis).toBeUndefined();
    expect(memory.state.queryMetrics).toHaveLength(0);
  });
});

describe("query_analysis: вход и запись", () => {
  it("фразы берутся из набора, если phrases не заданы", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ phrases: undefined, keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.phrases).toBe(2);
    expect(report.rows.map((row) => row.phrase)).toEqual(["пластиковые окна", "купить окна"]);
  });

  it("фраза не из набора не пишется в query_metrics", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|посторонняя фраза": ["https://x.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({
      phrases: ["пластиковые окна", "посторонняя фраза"],
      keywordSetId: SET,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.persisted).toBe(1);
    expect(report.rows[1]?.keywordId).toBeNull();
    expect(report.notes.join(" ")).toContain("не найдены в наборе");
  });

  it("повторный прогон обновляет query_metrics, а не дублирует", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });

    await handler.handle(context({ keywordSetId: SET }).ctx);
    expect(memory.state.queryMetrics).toHaveLength(2);
    await handler.handle(context({ keywordSetId: SET }).ctx);
    expect(memory.state.queryMetrics).toHaveLength(2);
  });

  it("compareRegion совпадает с region — validation", async () => {
    const memory = createMemoryStore();
    const handler = createQueryAnalysisHandler(memory.store, {});
    const { ctx } = context({ compareRegion: "213" });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("пустой вход без набора — validation", async () => {
    const memory = createMemoryStore();
    const handler = createQueryAnalysisHandler(memory.store, {});
    const { ctx } = context({ phrases: undefined });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("слишком много фраз — validation", async () => {
    const memory = createMemoryStore();
    const handler = createQueryAnalysisHandler(memory.store, {});
    const phrases = Array.from(
      { length: QUERY_ANALYSIS_LIMITS.maxPhrases + 1 },
      (_, index) => `фраза ${index}`,
    );
    const { ctx } = context({ phrases });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("сезонность не выдумывается: поле null и пометка в notes", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["пластиковые окна", "купить окна"]);
    const fixtures = fixturesFor({
      "yandex|213|desktop|пластиковые окна": ["https://a.test/1"],
      "yandex|213|desktop|купить окна": ["https://shop.test/1"],
    });
    const handler = createQueryAnalysisHandler(memory.store, { fixtures });
    const { ctx, job } = context({ keywordSetId: SET });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.seasonality).toBeNull();
    expect(report.notes.join(" ")).toContain("сезонность не считается");
  });
});
