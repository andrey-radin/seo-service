import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import { DEFAULT_TEXT_THRESHOLDS } from "./text-analyzer";
import { createTextAnalyzerHandler } from "./text-analyzer";
import { analyzeZoneRelevance, ZONE_RELEVANCE_LIMITS, type ZoneTexts } from "./zone-relevance";
import { createMemoryStore, createTestContext } from "./test-support";

type Loader = typeof fetchPage;

function zones(overrides: Partial<ZoneTexts> = {}): ZoneTexts {
  return {
    title: "Пластиковые окна в Москве — купить недорого",
    description: "Пластиковые окна под ключ: замер, монтаж и гарантия пять лет.",
    h1: "Пластиковые окна",
    h2: "Монтаж окон и цены",
    body:
      "Пластиковые окна в Москве ставят за один день. Монтаж окон включает замер, " +
      "доставку и отделку. Цены на окна зависят от профиля и стеклопакета. " +
      "Заказать окна можно на сайте, гарантия пять лет.",
    ...overrides,
  };
}

const baseInput = {
  source: {
    url: "https://site.test/okna",
    finalUrl: "https://site.test/okna",
    status: 200,
    contentType: "text/html",
  },
  thresholds: DEFAULT_TEXT_THRESHOLDS,
  useSerpMedian: false,
};

describe("analyzeZoneRelevance", () => {
  it("считает покрытие, вхождения и плотность по зонам", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones(),
      queries: ["пластиковые окна"],
    });

    expect(report.mode).toBe("zone_relevance");
    expect(report.zones.title.chars).toBeGreaterThan(0);
    expect(report.zones.body.lemmas).toBeGreaterThan(20);

    const query = report.queries[0];
    expect(query?.lemmas).toEqual(["пластиков", "окн"]);
    expect(query?.coverage.title).toBe(1);
    expect(query?.coverage.h1).toBe(1);
    expect(query?.phraseMatch.title).toBe(true);
    expect(query?.phraseMatch.description).toBe(true);
    // body: заголовков нет, фраза «пластиковые окна» встречается в первом предложении
    expect(query?.phraseMatch.body).toBe(true);
    expect(query?.occurrences.body).toBeGreaterThan(0);
    expect(query?.topZone).not.toBeNull();
  });

  it("находит повтор леммы в Title и H1", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones({
        title: "Окна, окна и ещё раз окна — пластиковые окна",
        h1: "Окна окна окна",
      }),
      queries: ["окна"],
    });

    const query = report.queries[0];
    expect(query?.titleRepeats).toEqual(["окн"]);
    expect(query?.h1Repeats).toEqual(["окн"]);
  });

  it("помечает переоптимизацию по плотности в тексте", () => {
    const repeated = Array.from({ length: 20 }, () => "окна").join(" ");
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones({ body: `${repeated} профиль стеклопакет монтаж замер доставка` }),
      queries: ["окна"],
      zoneDensityMax: 5,
    });

    const query = report.queries[0];
    expect(query?.densityHigh).toBe(true);
    expect(report.thresholds.zoneDensityMax).toBe(5);
  });

  it("не находит запрос, которого нет в зонах: покрытие 0 и topZone null", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones(),
      queries: ["холодильники"],
    });
    const query = report.queries[0];
    expect(query?.coverage.title).toBe(0);
    expect(query?.topZone).toBeNull();
    expect(query?.densityHigh).toBe(false);
  });

  it("игнорирует запрос из одних стоп-слов и объясняет это", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones(),
      queries: ["и в на"],
    });
    expect(report.queries).toEqual([]);
    expect(report.notes.some((note) => note.includes("только из стоп-слов"))).toBe(true);
  });

  it("useSerpMedian не имитируется: пишет причину", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones(),
      queries: ["окна"],
      useSerpMedian: true,
    });
    expect(report.notes.some((note) => note.includes("SERP-медианы"))).toBe(true);
  });

  it("в отчёт попадают метрики и флаги текста, пороги — применённые", () => {
    const report = analyzeZoneRelevance({
      ...baseInput,
      zones: zones(),
      queries: ["окна"],
      thresholds: { ...DEFAULT_TEXT_THRESHOLDS, waterMax: 5 },
    });

    expect(report.page.metrics.words).toBeGreaterThan(20);
    expect(report.thresholds.waterMax).toBe(5);
    expect(report.page.topLemmas.length).toBeLessThanOrEqual(10);
    expect(ZONE_RELEVANCE_LIMITS.densityMax).toBe(5);
  });
});

describe("createTextAnalyzerHandler (zone_relevance)", () => {
  const html =
    "<html><head><title>Пластиковые окна в Москве</title>" +
    "<meta name=\"description\" content=\"Окна под ключ с гарантией\"></head>" +
    "<body><h1>Пластиковые окна</h1><h2>Цены</h2><p>Монтаж окон за один день, замер бесплатно.</p></body></html>";

  function loaderFor(map: Record<string, FetchResult | string>): Loader {
    return (async (url: string) => {
      const found = map[url];
      if (found === undefined) throw new Error(`ECONNREFUSED ${url}`);
      if (typeof found === "string") {
        return {
          url,
          finalUrl: url,
          status: 200,
          ok: true,
          depth: 0,
          headers: {},
          contentType: "text/html",
          charset: "utf-8",
          body: found,
          bytes: Buffer.byteLength(found),
          truncated: false,
          ttfbMs: 1,
          redirects: [],
        } satisfies FetchResult;
      }
      return found;
    }) as Loader;
  }

  it("mode=zone_relevance пишет отчёт в manifest.zoneRelevance", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "text_analysis",
      payload: { mode: "zone_relevance", url: "https://site.test/okna", queries: ["окна"] },
    });

    const handler = createTextAnalyzerHandler(store, {
      fetchPageImpl: loaderFor({ "https://site.test/okna": html }),
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.zoneRelevance as
      | { mode: string; queries: Array<{ lemmas: string[]; coverage: { title: number } }> }
      | undefined;
    expect(report?.mode).toBe("zone_relevance");
    expect(report?.queries[0]?.lemmas).toEqual(["окн"]);
    expect(report?.queries[0]?.coverage.title).toBe(1);
    // Старый отчёт text_analysis не подменяется.
    expect(state.manifests.get(job.runId)?.textAnalysis).toBeUndefined();
  });

  it("без queries падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "text_analysis",
      payload: { mode: "zone_relevance", url: "https://site.test/okna", queries: [] },
    });
    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("без url падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "text_analysis",
      payload: { mode: "zone_relevance", queries: ["окна"] },
    });
    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("не-HTML по url — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "text_analysis",
      payload: { mode: "zone_relevance", url: "https://site.test/x.pdf", queries: ["окна"] },
    });
    const handler = createTextAnalyzerHandler(store, {
      fetchPageImpl: loaderFor({
        "https://site.test/x.pdf": {
          url: "https://site.test/x.pdf",
          finalUrl: "https://site.test/x.pdf",
          status: 200,
          ok: true,
          depth: 0,
          headers: {},
          contentType: "application/pdf",
          charset: "utf-8",
          body: "%PDF",
          bytes: 4,
          truncated: false,
          ttfbMs: 1,
          redirects: [],
        },
      }),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
