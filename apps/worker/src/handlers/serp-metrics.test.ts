import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import type { SerpFixtureMap } from "@seo/serp";
import { createMemoryStore, createTestContext } from "./test-support";
import { createSerpHandler } from "./serp";
import { buildSerpTargets } from "./serp-core";
import {
  analyzeQueryMetrics,
  commercialSignals,
  createSerpMetricsRunner,
  summarizeMetrics,
  type DomainMetricsRow,
  type MetricsDeps,
  type QueryMetricsReport,
  type SerpMetricsReport,
} from "./serp-metrics";

/** F-T2-03: анализ ТОП-10 на фикстурах и фейковом загрузчике (без сети). */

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
  title?: string;
  description?: string;
  h1?: string;
  text?: string;
  schema?: boolean;
}): string {
  const parts = ["<html><head>"];
  if (input.title) parts.push(`<title>${input.title}</title>`);
  if (input.description) {
    parts.push(`<meta name="description" content="${input.description}">`);
  }
  if (input.schema) {
    parts.push(
      '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product"}</script>',
    );
  }
  parts.push("</head><body>");
  if (input.h1) parts.push(`<h1>${input.h1}</h1>`);
  if (input.text) parts.push(`<p>${input.text}</p>`);
  parts.push("</body></html>");
  return parts.join("");
}

const fixtures: SerpFixtureMap = {
  "yandex|213|desktop|seo audit": {
    organic: [
      { url: "https://other.test/guide", title: "Guide" },
      { url: "https://www.example.com/seo", title: "Our page" },
      { url: "https://example.com/seo-2", title: "Our second" },
      { url: "https://third.test/tools", title: "Third" },
    ],
  },
};

function loaderFor(map: Record<string, FetchResult | Error>): Loader {
  return (async (url: string) => {
    const value = map[url];
    if (!value) throw new Error(`нет фейка для ${url}`);
    if (value instanceof Error) throw value;
    return value;
  }) as Loader;
}

function metricsPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: "serp_metrics",
    query: "seo audit",
    domain: "example.com",
    region: "213",
    device: "desktop",
    engine: "yandex",
    depth: 10,
    projectId: randomUUID(),
    ...overrides,
  };
}

function loadedReport(state: ReturnType<typeof createMemoryStore>["state"], runId: string): SerpMetricsReport {
  const report = state.manifests.get(runId)?.serpMetrics;
  if (!report) throw new Error("manifest.serpMetrics пуст");
  return report as SerpMetricsReport;
}

describe("commercialSignals", () => {
  it("находит цену, корзину, доставку и телефон, не гадая по домену", () => {
    const text =
      "Купить окна от 12 500 ₽. Добавить в корзину. Доставка по Москве. Звоните +7 (495) 123-45-67";
    expect(commercialSignals(text).sort()).toEqual(
      ["cart", "delivery", "phone", "price"].sort(),
    );
    expect(commercialSignals("обычный информационный текст")).toEqual([]);
    expect(commercialSignals("")).toEqual([]);
  });
});

describe("summarizeMetrics", () => {
  function row(overrides: Partial<DomainMetricsRow>): DomainMetricsRow {
    return {
      url: "https://x.test/",
      host: "x.test",
      domain: "x.test",
      position: 1,
      ours: false,
      status: 200,
      ttfbMs: 100,
      bytes: 1000,
      title: "t",
      titlePx: 200,
      description: null,
      descriptionPx: null,
      h1: ["h"],
      h1Count: 1,
      words: 500,
      schemaTypes: [],
      commercialSignals: [],
      issues: [],
      error: null,
      ...overrides,
    };
  }

  it("считает медианы только по прочитанным страницам", () => {
    const medians = summarizeMetrics([
      row({ titlePx: 100, words: 100, ttfbMs: 50, schemaTypes: ["Product"] }),
      row({ titlePx: 300, words: 300, ttfbMs: 150 }),
      row({ titlePx: 200, words: 200, ttfbMs: 100, schemaTypes: ["Article"] }),
      row({ titlePx: null, words: 0, ttfbMs: null, error: "network" }),
    ]);
    if (!medians) throw new Error("unreachable");
    expect(medians.titlePx).toBe(200);
    expect(medians.words).toBe(200);
    expect(medians.ttfbMs).toBe(100);
    // schema есть у 2 из 3 реально прочитанных страниц.
    expect(medians.schemaCoverage).toBeCloseTo(0.667, 3);
  });

  it("без прочитанных страниц медиан нет (не нули)", () => {
    expect(summarizeMetrics([row({ error: "timeout", status: null })])).toBeNull();
    expect(summarizeMetrics([])).toBeNull();
  });
});

describe("analyzeQueryMetrics", () => {
  async function run(budgetPages: number, loader: Loader): Promise<QueryMetricsReport> {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload(),
    });
    const targets = await buildSerpTargets(ctx, store, { fixtures });
    const target = targets[0];
    if (!target) throw new Error("unreachable");
    return analyzeQueryMetrics(
      { ctx, store, options: { fixtures }, deps: { loader } },
      target,
      { pages: budgetPages },
    );
  }

  const pages: Record<string, FetchResult | Error> = {
    "https://other.test/guide": page(
      "https://other.test/guide",
      html({ title: "Guide", h1: "Guide" }),
    ),
    "https://www.example.com/seo": page(
      "https://www.example.com/seo",
      html({
        title: "Наш SEO-аудит",
        description: "Описание",
        h1: "Аудит",
        text: "Купить аудит от 10 000 ₽",
        schema: true,
      }),
      { ttfbMs: 80 },
    ),
    "https://example.com/seo-2": page(
      "https://example.com/seo-2",
      html({ title: "Вторая", h1: "Вторая", text: "Доставка" }),
      { ttfbMs: 120 },
    ),
    "https://third.test/tools": new Error("ECONNRESET"),
  };

  it("помечает наш URL, считает медианы и ошибки по страницам", async () => {
    const report = await run(10, loaderFor(pages));

    expect(report.provider.startsWith("fixture:")).toBe(true);
    expect(report.rows).toHaveLength(4);
    expect(report.checked).toBe(3);
    expect(report.failed).toBe(1);
    expect(report.skipped).toBe(0);

    const ours = report.rows.filter((row) => row.ours);
    expect(ours.map((row) => row.url)).toEqual([
      "https://www.example.com/seo",
      "https://example.com/seo-2",
    ]);
    expect(report.our?.url).toBe("https://www.example.com/seo");
    expect(report.our?.commercialSignals).toContain("price");

    expect(report.rows.find((row) => row.url === "https://third.test/tools")?.error).toContain(
      "ECONNRESET",
    );
    // Недоступная страница не попадает в медианы.
    expect(report.medians?.ttfbMs).toBe(100);
    expect(report.medians?.schemaCoverage).toBeCloseTo(1 / 3, 3);
    expect(report.notes).toEqual([]);
  });

  it("уважает бюджет страниц и пишет skipped", async () => {
    const report = await run(2, loaderFor(pages));
    expect(report.rows).toHaveLength(2);
    expect(report.skipped).toBe(2);
    expect(report.notes.join(" ")).toContain("не проверено 2 URL");
  });

  it("если нашего домена нет в ТОП — это note, а не ошибка", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload({ domain: "absent.test" }),
    });
    const targets = await buildSerpTargets(ctx, store, { fixtures });
    const target = targets[0];
    if (!target) throw new Error("unreachable");
    const report = await analyzeQueryMetrics(
      { ctx, store, options: { fixtures }, deps: { loader: loaderFor(pages) } },
      target,
      { pages: 10 },
    );
    expect(report.our).toBeNull();
    expect(report.notes.join(" ")).toContain("absent.test");
  });

  it("недоступная выдача — error в отчёте, страницы не тянутся", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload({ query: "нет фикстуры" }),
    });
    const targets = await buildSerpTargets(ctx, store, { fixtures });
    const target = targets[0];
    if (!target) throw new Error("unreachable");
    let calls = 0;
    const loader = (async () => {
      calls += 1;
      throw new Error("не должно вызываться");
    }) as unknown as Loader;
    const report = await analyzeQueryMetrics(
      { ctx, store, options: { fixtures }, deps: { loader } },
      target,
      { pages: 10 },
    );
    expect(report.error).toContain("source_unavailable");
    expect(report.rows).toEqual([]);
    expect(report.medians).toBeNull();
    expect(calls).toBe(0);
  });
});

describe("createSerpMetricsRunner", () => {
  const deps: MetricsDeps = {
    loader: loaderFor({
      "https://other.test/guide": page(
        "https://other.test/guide",
        html({ title: "Guide", h1: "Guide" }),
      ),
      "https://www.example.com/seo": page(
        "https://www.example.com/seo",
        html({ title: "Наш", h1: "Наш", text: "купить", schema: true }),
      ),
      "https://example.com/seo-2": page(
        "https://example.com/seo-2",
        html({ title: "Второй", h1: "Второй" }),
      ),
      "https://third.test/tools": page(
        "https://third.test/tools",
        html({ title: "Третий", h1: "Третий" }),
      ),
    }),
  };

  it("пишет manifest.serpMetrics и отдаёт полноту", async () => {
    const { store, state } = createMemoryStore();
    const runner = createSerpMetricsRunner(store, { fixtures }, deps);
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload(),
    });

    const result = await runner(ctx);
    expect(result?.completeness).toBe(1);

    const report = loadedReport(state, job.runId);
    expect(report.queryCount).toBe(1);
    expect(report.pagesFetched).toBe(4);
    expect(report.queries[0]?.our?.url).toBe("https://www.example.com/seo");
    expect(report.queries[0]?.top).toBe(4);
    expect(report.notes.join(" ")).toContain("TOP-10");
  });

  it("без домена проекта — validation, а не пустой отчёт", async () => {
    const { store, state } = createMemoryStore();
    const runner = createSerpMetricsRunner(store, { fixtures }, deps);
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload({ domain: undefined, projectId: randomUUID() }),
    });

    await expect(runner(ctx)).rejects.toMatchObject({ code: "validation" });
    expect(state.manifests.get(job.runId)?.serpMetrics).toBeUndefined();
  });

  it("недоступная выдача по всем фразам — source_unavailable", async () => {
    const { store, state } = createMemoryStore();
    const runner = createSerpMetricsRunner(store, { fixtures }, deps);
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload({ query: "нет фикстуры" }),
    });

    await expect(runner(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
    // Отчёт всё равно записан: видно, что именно не сработало.
    expect(loadedReport(state, job.runId).queries[0]?.error).toContain("source_unavailable");
  });
});

describe("проводка через createSerpHandler", () => {
  it("mode=serp_metrics уходит в раннер и не пишет positions", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, {
      fixtures,
      fetchPageImpl: loaderFor({
        "https://other.test/guide": page(
          "https://other.test/guide",
          html({ title: "Guide", h1: "Guide" }),
        ),
        "https://www.example.com/seo": page(
          "https://www.example.com/seo",
          html({ title: "Наш", h1: "Наш" }),
        ),
        "https://example.com/seo-2": page(
          "https://example.com/seo-2",
          html({ title: "Второй", h1: "Второй" }),
        ),
        "https://third.test/tools": page(
          "https://third.test/tools",
          html({ title: "Третий", h1: "Третий" }),
        ),
      }),
    });
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: metricsPayload(),
    });

    await handler.handle(ctx);
    expect(state.manifests.get(job.runId)?.serpMetrics).toBeDefined();
    expect(state.serpPositions).toHaveLength(0);
    expect(state.manifestItems.get(job.runId)?.get("serp")).toBeUndefined();
  });
});
