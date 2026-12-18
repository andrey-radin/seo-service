import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import {
  analyzeTextSource,
  buildCloud,
  createTextAnalyzerHandler,
  DEFAULT_TEXT_THRESHOLDS,
  thresholdsFromConfig,
  type TextAnalyzerInput,
} from "./text-analyzer";
import { createMemoryStore, createTestContext, fullPage, mapTransport, resolvePublic, seedPage } from "./test-support";

type Loader = typeof fetchPage;

const LONG_TEXT =
  "Пластиковые окна в Москве устанавливают быстро и аккуратно. " +
  "Монтаж пластиковых окон занимает один день, замер бесплатный. " +
  "Мы ставим окна с гарантией, обслуживаем и ремонтируем окна. " +
  "Закажите пластиковые окна у нас, и монтаж пройдёт без пыли.";

function htmlPage(title: string, body: string): string {
  return `<html lang="ru"><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
}

function result(url: string, html: string, status = 200, contentType = "text/html"): FetchResult {
  return {
    url,
    finalUrl: url,
    status,
    ok: status < 400,
    depth: 0,
    headers: {},
    contentType,
    charset: "utf-8",
    body: html,
    bytes: Buffer.byteLength(html),
    truncated: false,
    ttfbMs: 1,
    redirects: [],
  };
}

function loaderFor(pages: Record<string, string | FetchResult>): Loader {
  return (async (url: string) => {
    const page = pages[url];
    if (page === undefined) throw new Error(`ECONNREFUSED ${url}`);
    return typeof page === "string" ? result(url, page) : page;
  }) as Loader;
}

function input(overrides: Partial<TextAnalyzerInput> = {}): TextAnalyzerInput {
  return {
    url: null,
    text: LONG_TEXT,
    shingleSize: 3,
    compareWithCrawl: false,
    dropStopwords: false,
    thresholds: DEFAULT_TEXT_THRESHOLDS,
    ...overrides,
  };
}

describe("thresholdsFromConfig", () => {
  it("берёт пороги из scoring_config и добивает значениями по умолчанию", () => {
    const thresholds = thresholdsFromConfig({ waterMax: 50, nauseaMax: 12 });
    expect(thresholds.waterMax).toBe(50);
    expect(thresholds.nauseaMax).toBe(12);
    expect(thresholds.spamMax).toBe(DEFAULT_TEXT_THRESHOLDS.spamMax);
    expect(thresholds.minInternalUniqueness).toBe(DEFAULT_TEXT_THRESHOLDS.minInternalUniqueness);
  });

  it("не пропускает NaN и отсутствующий конфиг", () => {
    expect(thresholdsFromConfig(null)).toEqual(DEFAULT_TEXT_THRESHOLDS);
    expect(thresholdsFromConfig({ waterMax: Number.NaN }).waterMax).toBe(
      DEFAULT_TEXT_THRESHOLDS.waterMax,
    );
  });
});

describe("buildCloud", () => {
  it("считает леммы по убыванию частоты", () => {
    const cloud = buildCloud(LONG_TEXT);
    expect(cloud.length).toBeGreaterThan(0);
    expect(cloud[0]?.count).toBeGreaterThanOrEqual(cloud[1]?.count ?? 0);
    expect(cloud.every((entry) => entry.lemma.length > 0)).toBe(true);
  });

  it("dropStopwords убирает русские стоп-слова", () => {
    const withStops = buildCloud("и в на окна окна");
    const withoutStops = buildCloud("и в на окна окна", { dropStopwords: true });
    expect(withStops.some((entry) => entry.lemma === "и")).toBe(false);
    expect(withoutStops.map((entry) => entry.lemma)).toEqual(["окн"]);
    expect(withoutStops[0]?.count).toBe(2);
  });

  it("уважает лимит облака", () => {
    expect(buildCloud(LONG_TEXT, { dropStopwords: false, limit: 3 })).toHaveLength(3);
  });
});

describe("analyzeTextSource (text)", () => {
  it("считает метрики §17.11 и флаги по порогам", async () => {
    const report = await analyzeTextSource(input(), { loader: loaderFor({}) });

    expect(report.mode).toBe("text");
    expect(report.source).toBeNull();
    expect(report.metrics.words).toBeGreaterThan(20);
    expect(report.metrics.charsWithSpaces).toBe(LONG_TEXT.length);
    expect(report.metrics.classicNausea).toBe(report.metrics.maxLemmaFrequency);
    expect(report.metrics.academicNausea).toBeCloseTo(
      Math.sqrt(report.metrics.classicNausea),
      3,
    );
    expect(report.metrics.internalUniqueness).toBeGreaterThan(0);
    expect(report.shingleSize).toBe(3);
    expect(report.corpus).toBeNull();
    expect(report.sample.length).toBeLessThanOrEqual(500);
  });

  it("высокая водность поднимает флаг по переданному порогу", async () => {
    const watery = "и в на это как что для или но а не то";
    const report = await analyzeTextSource(
      input({ text: watery, thresholds: { ...DEFAULT_TEXT_THRESHOLDS, waterMax: 10 } }),
      { loader: loaderFor({}) },
    );
    expect(report.metrics.wateriness).toBeGreaterThan(0.1);
    expect(report.flags.waterinessHigh).toBe(true);
  });

  it("пустой после токенизации текст даёт note, а не пустоту без объяснений", async () => {
    const report = await analyzeTextSource(input({ text: "!!! ... ???" }), {
      loader: loaderFor({}),
    });
    expect(report.metrics.words).toBe(0);
    expect(report.notes.some((note) => note.includes("нет токенов"))).toBe(true);
  });

  it("compareWithCrawl для прямого текста не имитируется, а объясняется", async () => {
    const report = await analyzeTextSource(input({ compareWithCrawl: true }), {
      loader: loaderFor({}),
    });
    expect(report.corpus).toBeNull();
    expect(report.notes.some((note) => note.includes("compareWithCrawl игнорируется"))).toBe(true);
  });
});

describe("analyzeTextSource (url)", () => {
  it("берёт текст страницы и фиксирует источник", async () => {
    const loader = loaderFor({
      "https://site.test/page": htmlPage("Окна", LONG_TEXT),
    });

    const report = await analyzeTextSource(input({ url: "https://site.test/page", text: null }), {
      loader,
    });

    expect(report.mode).toBe("url");
    expect(report.source).toEqual({
      url: "https://site.test/page",
      finalUrl: "https://site.test/page",
      status: 200,
      contentType: "text/html",
    });
    expect(report.metrics.words).toBeGreaterThan(20);
    expect(report.notes).toEqual([]);
  });

  it("не-HTML — явная ошибка validation, а не нулевые метрики", async () => {
    const loader = loaderFor({
      "https://site.test/doc.pdf": result("https://site.test/doc.pdf", "%PDF", 200, "application/pdf"),
    });
    await expect(
      analyzeTextSource(input({ url: "https://site.test/doc.pdf", text: null }), { loader }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("сравнивает с корпусом краула: похожая страница даёт высокий Jaccard", async () => {
    const duplicate = LONG_TEXT;
    const loader = loaderFor({
      "https://site.test/a": htmlPage("A", LONG_TEXT),
      "https://site.test/b": htmlPage("B", duplicate),
      "https://site.test/c": htmlPage("C", "Совсем другой текст про ремонт холодильников и стиральных машин."),
      "https://site.test/dead": result("https://site.test/dead", "", 500, "text/html"),
    });

    const report = await analyzeTextSource(
      input({
        url: "https://site.test/a",
        text: null,
        compareWithCrawl: true,
        dropStopwords: false,
      }),
      {
        loader,
        corpusUrls: [
          "https://site.test/b",
          "https://site.test/c",
          "https://site.test/dead",
          "https://site.test/missing",
        ],
      },
    );

    expect(report.corpus).not.toBeNull();
    expect(report.corpus?.source).toBe("crawl_pages");
    expect(report.corpus?.documents).toBe(2);
    expect(report.corpus?.closestUrl).toBe("https://site.test/b");
    expect(report.corpus?.maxJaccardVsDocument).toBeGreaterThan(0.9);
    expect(report.notes.some((note) => note.includes("загружено 2 из 4"))).toBe(true);
  });

  it("без страниц корпуса пишет причину, а не нули без объяснений", async () => {
    const loader = loaderFor({ "https://site.test/a": htmlPage("A", LONG_TEXT) });
    const report = await analyzeTextSource(
      input({ url: "https://site.test/a", text: null, compareWithCrawl: true }),
      { loader, corpusUrls: [] },
    );

    expect(report.corpus?.documents).toBe(0);
    expect(report.corpus?.note).toContain("не выполнено");
  });
});

describe("createTextAnalyzerHandler", () => {
  it("пишет отчёт в manifest.textAnalysis", async () => {
    const { store, state } = createMemoryStore();
    const loader = loaderFor({ "https://site.test/a": htmlPage("Окна", LONG_TEXT) });
    const { ctx, job } = createTestContext({
      kind: "text_analysis",
      payload: { url: "https://site.test/a", shingleSize: 4, dropStopwords: true },
    });

    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loader });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.textAnalysis as
      | { mode: string; shingleSize: number; dropStopwords: boolean; metrics: { words: number } }
      | undefined;
    expect(report?.mode).toBe("url");
    expect(report?.shingleSize).toBe(4);
    expect(report?.dropStopwords).toBe(true);
    expect(report?.metrics.words).toBeGreaterThan(20);
  });

  it("compareWithCrawl берёт корпус из crawl_pages этого run", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/a" });
    seedPage(state, { url: "https://site.test/b" });

    const loader = loaderFor({
      "https://site.test/a": htmlPage("A", LONG_TEXT),
      "https://site.test/b": htmlPage("B", LONG_TEXT),
    });
    const { ctx, job } = createTestContext({
      kind: "text_analysis",
      payload: { url: "https://site.test/a", compareWithCrawl: true },
    });

    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loader });
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.textAnalysis as
      | { corpus: { documents: number; closestUrl: string | null } | null }
      | undefined;
    expect(report?.corpus?.documents).toBe(1);
    expect(report?.corpus?.closestUrl).toBe("https://site.test/b");
  });

  it("без url и text падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "text_analysis", payload: {} });
    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("url и text вместе падают validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "text_analysis",
      payload: { url: "https://site.test/", text: "x" },
    });
    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser lane честно engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "text_analysis",
      lane: "browser",
      payload: { text: LONG_TEXT },
    });
    const handler = createTextAnalyzerHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("renderJs=true: browser-lane читает страницу через рендер-транспорт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "text_analysis",
      lane: "browser",
      payload: { url: "https://site.test/", renderJs: true },
    });
    let closed = false;
    const transport = Object.assign(
      mapTransport({ "https://site.test/": fullPage("Рендер JS") }),
      { close: async () => { closed = true; } },
    );
    const handler = createTextAnalyzerHandler(store, {
      renderTransportFactory: async () => transport,
      resolveHost: resolvePublic,
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    expect(state.manifests.get(job.runId)?.textAnalysis).toBeTruthy();
    expect(closed).toBe(true);
  });
});
