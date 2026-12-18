import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import type { SerpFixtureMap } from "@seo/serp";
import { createMemoryStore, createTestContext, mapTransport, resolvePublic } from "./test-support";
import {
  createOptimizationScoreHandler,
  summarizeOptimizationMedians,
  type OptimizationScoreReport,
} from "./optimization-score";

/** F-T2-11: обработчик на фейковом загрузчике и фикстурах SERP (без сети). */

type Loader = typeof fetchPage;

function page(url: string, body: string, opts: Partial<FetchResult> = {}): FetchResult {
  return {
    url,
    finalUrl: url,
    status: 200,
    ok: true,
    depth: 0,
    headers: {},
    contentType: "text/html",
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    ttfbMs: 100,
    redirects: [],
    ...opts,
  };
}

function html(input: {
  title: string;
  h1: string;
  h2?: string[];
  text: string;
  description?: string;
}): string {
  return (
    `<html lang="ru"><head><title>${input.title}</title>` +
    (input.description
      ? `<meta name="description" content="${input.description}">`
      : "") +
    `</head><body><h1>${input.h1}</h1>` +
    (input.h2 ?? []).map((heading) => `<h2>${heading}</h2>`).join("") +
    `<p>${input.text}</p></body></html>`
  );
}

function loaderFor(map: Record<string, FetchResult | Error>): Loader {
  return (async (url: string) => {
    const value = map[url];
    if (!value) throw new Error(`нет фейка для ${url}`);
    if (value instanceof Error) throw value;
    return value;
  }) as Loader;
}

const fixtures: SerpFixtureMap = {
  "yandex|213|desktop|окна пвх": {
    organic: [
      { url: "https://other.test/a", title: "Окна ПВХ" },
      { url: "https://other.test/b", title: "Пластиковые окна" },
    ],
  },
};

const OUR_URL = "https://site.test/windows";
const TEXT = "Окна ПВХ устанавливаем в Москве ".repeat(40);

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: "72914112-a36c-4110-b855-bc16c1cc0239",
    pairs: [{ url: OUR_URL, query: "окна пвх" }],
    useSerpMedian: false,
    region: "213",
    device: "desktop",
    engine: "yandex",
    renderJs: false,
    ...overrides,
  };
}

function loader(): Loader {
  return loaderFor({
    [OUR_URL]: page(
      OUR_URL,
      html({
        title: "Купить окна ПВХ в Москве",
        description: "Окна ПВХ с установкой",
        h1: "Окна ПВХ",
        h2: ["Окна ПВХ в Москве", "Цены на окна"],
        text: TEXT,
      }),
    ),
    "https://other.test/a": page(
      "https://other.test/a",
      html({
        title: "Окна ПВХ — каталог",
        description: "Пластиковые окна",
        h1: "Окна ПВХ",
        h2: ["Каталог"],
        text: "Окна ПВХ ".repeat(30),
      }),
    ),
    "https://other.test/b": page(
      "https://other.test/b",
      html({
        title: "Пластиковые окна",
        description: "Окна под ключ",
        h1: "Окна",
        h2: ["Монтаж", "Цены"],
        text: "Пластиковые окна ".repeat(60),
      }),
    ),
  });
}

function reportOf(state: ReturnType<typeof createMemoryStore>["state"], runId: string): OptimizationScoreReport {
  const report = state.manifests.get(runId)?.optimizationScore;
  if (!report) throw new Error("manifest.optimizationScore пуст");
  return report as OptimizationScoreReport;
}

describe("summarizeOptimizationMedians", () => {
  it("считает медианы по прочитанным страницам и возвращает null на пустом наборе", () => {
    expect(summarizeOptimizationMedians([])).toBeNull();
    const result = summarizeOptimizationMedians([
      {
        titlePx: 400,
        words: 100,
        h1Count: 1,
        h2Count: 2,
        titleCoverage: 1,
        h1Coverage: 1,
        h2Coverage: 0.5,
        bodyCoverage: 1,
        densityPct: 2,
      },
      {
        titlePx: 600,
        words: 300,
        h1Count: 1,
        h2Count: 4,
        titleCoverage: 0.5,
        h1Coverage: 1,
        h2Coverage: 1,
        bodyCoverage: 0.5,
        densityPct: 4,
      },
    ]);
    expect(result).toMatchObject({
      documents: 2,
      titlePx: 500,
      words: 200,
      h1Count: 1,
      h2Count: 3,
      titleCoverage: 0.75,
      h1Coverage: 1,
      h2Coverage: 0.75,
      bodyCoverage: 0.75,
      densityPct: 3,
    });
  });
});

describe("createOptimizationScoreHandler", () => {
  it("без медианы ТОП пишет per-page скор и абсолютные пороги", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "optimization_score", payload: payload() });
    const handler = createOptimizationScoreHandler(store, { fetchPageImpl: loader() });

    await handler.handle(ctx);

    expect(state.scores).toHaveLength(1);
    expect(state.scores[0]).toMatchObject({
      kind: "optimization",
      scope: "page",
      url: OUR_URL,
      scoringVersion: "1.0.0",
    });
    expect(state.scores[0]!.value).toBeGreaterThan(0);
    const report = reportOf(state, ctx.job.runId);
    expect(report).toMatchObject({ pairs: 1, scored: 1, failed: 0, useSerpMedian: false });
    expect(report.rows[0]!.medians).toBeNull();
    expect(report.rows[0]!.serp).toBeNull();
    expect(report.rows[0]!.notes.join(" ")).toContain("useSerpMedian=false");
  });

  it("с медианой ТОП читает страницы выдачи и сравнивает с ними", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "optimization_score",
      payload: payload({ useSerpMedian: true }),
    });
    const handler = createOptimizationScoreHandler(store, {
      fetchPageImpl: loader(),
      serp: { fixtures },
    });

    await handler.handle(ctx);

    const report = reportOf(state, ctx.job.runId);
    expect(report.useSerpMedian).toBe(true);
    expect(report.medianPages).toBe(2);
    expect(report.rows[0]!.medians?.documents).toBe(2);
    expect(report.rows[0]!.serp).toMatchObject({ status: "found", top: 2, checked: 2 });
    expect(state.scores[0]!.breakdown).toMatchObject({ medians: { documents: 2 } });
  });

  it("недоступная выдача оставляет медиану null и пометку", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "optimization_score",
      payload: payload({ useSerpMedian: true }),
    });
    const handler = createOptimizationScoreHandler(store, {
      fetchPageImpl: loader(),
      serp: { fixtures: {} },
    });

    await handler.handle(ctx);

    const report = reportOf(state, ctx.job.runId);
    expect(report.rows[0]!.medians).toBeNull();
    expect(report.rows[0]!.serp?.status).toBe("unavailable");
    expect(report.rows[0]!.notes.join(" ")).toContain("выдача недоступна");
  });

  it("если не удалось оценить ни одну пару — source_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "optimization_score", payload: payload() });
    const handler = createOptimizationScoreHandler(store, {
      fetchPageImpl: loaderFor({}),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
  });

  it("browser lane и Google SERP честно отказывают", async () => {
    const { store } = createMemoryStore();
    const browser = createTestContext({
      kind: "optimization_score",
      lane: "browser",
      payload: payload(),
    });
    await expect(
      createOptimizationScoreHandler(store, { fetchPageImpl: loader() }).handle(browser.ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });

    const google = createTestContext({
      kind: "optimization_score",
      payload: payload({ useSerpMedian: true, engine: "google" }),
    });
    await expect(
      createOptimizationScoreHandler(store, { fetchPageImpl: loader() }).handle(google.ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("renderJs=true: browser-lane читает страницу через рендер-транспорт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "optimization_score",
      lane: "browser",
      payload: payload({ renderJs: true }),
    });
    let closed = false;
    const html =
      "<html lang=\"ru\"><head><title>Купить окна ПВХ в Москве</title>" +
      "<meta name=\"description\" content=\"Окна ПВХ с установкой\"></head>" +
      "<body><h1>Окна ПВХ</h1><h2>Окна ПВХ в Москве</h2><h2>Цены на окна</h2>" +
      `<p>${TEXT}</p></body></html>`;
    const transport = Object.assign(
      mapTransport({ [OUR_URL]: html }),
      { close: async () => { closed = true; } },
    );
    const handler = createOptimizationScoreHandler(store, {
      renderTransportFactory: async () => transport,
      resolveHost: resolvePublic,
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = reportOf(state, job.runId);
    expect(report.scored).toBe(1);
    expect(report.rows[0]?.source?.status).toBe(200);
    expect(closed).toBe(true);
  });

  it("renderJs=true + engine=google: SERP идёт через browser-транспорт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "optimization_score",
      lane: "browser",
      env: { SERP_BROWSER_ENABLED: "true", SERP_PACING_MS: "1" },
      payload: payload({ renderJs: true, engine: "google", useSerpMedian: true }),
    });
    const competitorUrl = "https://example.com/page";
    const html =
      "<html lang=\"en\"><head><title>Окна ПВХ купить</title></head>" +
      "<body><h1>Окна ПВХ</h1><h2>Окна ПВХ в Москве</h2><h2>Цены</h2>" +
      `<p>${TEXT}</p></body></html>`;
    let browserClosed = false;
    const renderTransport = Object.assign(
      mapTransport({ [OUR_URL]: html, [competitorUrl]: html }),
      { close: async () => undefined },
    );
    const googleHtml = '<a href="/url?q=https://example.com/page&amp;sa=U"><h3>Наш</h3></a>';
    const handler = createOptimizationScoreHandler(store, {
      renderTransportFactory: async () => renderTransport,
      resolveHost: resolvePublic,
      serp: {
        createSerpTransport: async () => ({
          fetchHtml: async () => googleHtml,
          close: async () => { browserClosed = true; },
        }),
      },
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = reportOf(state, job.runId);
    expect(report.rows[0]?.serp?.status).toBe("found");
    expect(report.rows[0]?.serp?.provider).toBe("browser");
    expect(browserClosed).toBe(true);
  });

  it("пустой список пар — ошибка валидации", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "optimization_score",
      payload: payload({ pairs: [] }),
    });
    await expect(
      createOptimizationScoreHandler(store, { fetchPageImpl: loader() }).handle(ctx),
    ).rejects.toMatchObject({ code: "validation" });
  });
});
