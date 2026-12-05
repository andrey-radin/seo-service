import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SerpFixtureMap, SerpOrganicResult } from "@seo/serp";
import { createMemoryStore, createTestContext } from "./test-support";
import {
  DISCOVERY_LIMITS,
  aggregateCompetitors,
  analyzeCompetitorContentGaps,
  classifySiteType,
  createCompetitorDiscoveryHandler,
  jaccard,
  weightForPosition,
  type CompetitorDiscoveryReport,
} from "./competitors";

/** F-T2-04: discovery на фикстурах, без сети. */

function organic(entries: Array<[string, number]>): SerpOrganicResult[] {
  return entries.map(([url, position]) => {
    const host = new URL(url).hostname;
    return {
      position,
      url,
      host,
      domain: host.replace(/^www\./, ""),
      title: `title ${url}`,
      // Коммерческий сниппет: иначе site_type честно останется unknown
      // и direct_competitor не выставится (§17.14).
      snippet: `snippet ${url} — услуги под ключ`,
      highlights: [],
    };
  });
}

const fixtures: SerpFixtureMap = {
  "yandex|213|desktop|seo audit": {
    organic: [
      { url: "https://example.com/audit", title: "Наш аудит" },
      { url: "https://comp-a.test/", title: "Аудит под ключ" },
      { url: "https://comp-b.test/", title: "Отзывы о аудите" },
      { url: "https://one-hit.test/", title: "Единичный" },
    ],
  },
  "yandex|213|desktop|seo services": {
    organic: [
      { url: "https://comp-a.test/services", title: "Услуги SEO" },
      { url: "https://example.com/services", title: "Наши услуги" },
      { url: "https://comp-b.test/services", title: "Сравнение цен" },
    ],
  },
  "yandex|213|desktop|seo pricing": {
    organic: [
      { url: "https://comp-a.test/pricing", title: "Цены" },
      { url: "https://comp-c.test/pricing", title: "Прайс" },
    ],
  },
};

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: randomUUID(),
    queries: ["seo audit", "seo services", "seo pricing"],
    region: "213",
    device: "desktop",
    engine: "yandex",
    depth: 10,
    ...overrides,
  };
}

function discoveryReport(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): CompetitorDiscoveryReport {
  const report = state.manifests.get(runId)?.competitors;
  if (!report) throw new Error("manifest.competitors пуст");
  return report as CompetitorDiscoveryReport;
}

describe("weightForPosition", () => {
  it("позиция 1 весит 1, дальше падает логарифмически", () => {
    expect(weightForPosition(1)).toBe(1);
    expect(weightForPosition(3)).toBeCloseTo(1 / Math.log2(4), 6);
    expect(weightForPosition(10)).toBeLessThan(weightForPosition(5));
    // Некорректная позиция не даёт NaN/Infinity.
    expect(weightForPosition(0)).toBe(0);
    expect(weightForPosition(Number.NaN)).toBe(0);
  });
});

describe("jaccard", () => {
  it("считает пересечение множеств, пустое объединение — 0", () => {
    expect(jaccard(new Set(["a", "b"]), new Set(["b", "c"]))).toBeCloseTo(1 / 3, 6);
    expect(jaccard(new Set(["a"]), new Set(["a"]))).toBe(1);
    expect(jaccard(new Set(), new Set())).toBe(0);
    expect(jaccard(new Set(["a"]), new Set())).toBe(0);
  });
});

describe("classifySiteType", () => {
  it("различает агрегатор, маркетплейс, магазин и инфо", () => {
    expect(classifySiteType("Сравнение цен и отзывы о магазинах").siteType).toBe("aggregator");
    expect(classifySiteType("Маркетплейс товаров").siteType).toBe("marketplace");
    expect(classifySiteType("Купить окна, доставка по Москве").siteType).toBe("shop");
    expect(classifySiteType("Что такое PostgreSQL").siteType).toBe("informational");
    expect(classifySiteType("Услуги под ключ").siteType).toBe("service");
  });

  it("без сигналов — unknown и не commercial (не гадаем)", () => {
    expect(classifySiteType("")).toEqual({ siteType: "unknown", commercial: false });
    expect(classifySiteType("просто текст про окна")).toEqual({
      siteType: "unknown",
      commercial: false,
    });
  });

  it("инфо-страница не считается коммерческим конкурентом", () => {
    const verdict = classifySiteType("Что такое SEO и документация");
    expect(verdict.commercial).toBe(false);
  });
});

describe("aggregateCompetitors", () => {
  const snapshots = [
    {
      query: "seo audit",
      organic: organic([
        ["https://example.com/audit", 1],
        ["https://comp-a.test/", 2],
        ["https://comp-b.test/", 3],
        ["https://one-hit.test/", 4],
      ]),
    },
    {
      query: "seo services",
      organic: organic([
        ["https://comp-a.test/services", 1],
        ["https://example.com/services", 2],
        ["https://comp-b.test/services", 5],
      ]),
    },
    {
      query: "seo pricing",
      organic: organic([
        ["https://comp-a.test/pricing", 1],
        ["https://comp-c.test/pricing", 7],
      ]),
    },
  ];

  it("считает queries_seen, top-N и SoV по объединению фраз", () => {
    const result = aggregateCompetitors(snapshots, "example.com");

    expect(result.ourDomain).toBe("example.com");
    expect(result.ourQueries.sort()).toEqual(["seo audit", "seo services"]);

    const compA = result.candidates.find((entry) => entry.domain === "comp-a.test");
    if (!compA) throw new Error("comp-a.test не найден");
    expect(compA.queriesSeen).toBe(3);
    expect(compA.top3Count).toBe(3);
    expect(compA.top10Count).toBe(3);
    expect(compA.bestPosition).toBe(1);
    expect(compA.closeness).toBeCloseTo(2 / 3, 4);
    expect(compA.coVisibility).toBe(1);
    // «Услуги/сравнение цен» — коммерческий текст, близость выше порога.
    expect(compA.directCompetitor).toBe(true);

    const compB = result.candidates.find((entry) => entry.domain === "comp-b.test");
    if (!compB) throw new Error("comp-b.test не найден");
    expect(compB.top3Count).toBe(1);
    expect(compB.top10Count).toBe(2);

    // Наш домен в кандидаты не попадает.
    expect(result.candidates.some((entry) => entry.domain === "example.com")).toBe(false);
  });

  it("домены ниже порога queries_seen уходят в belowThreshold", () => {
    const result = aggregateCompetitors(snapshots, "example.com");
    const below = result.belowThreshold.map((entry) => entry.domain).sort();
    expect(below).toEqual(["comp-c.test", "one-hit.test"]);
    expect(result.candidates).toHaveLength(2);
    expect(DISCOVERY_LIMITS.candidateThreshold).toBe(2);
  });

  it("SoV суммируется в 1 по всем доменам и упорядочен по видимости", () => {
    const result = aggregateCompetitors(snapshots, "example.com");
    const all = [...result.candidates, ...result.belowThreshold];
    const sum = all.reduce((total, entry) => total + entry.sov, 0);
    expect(sum).toBeCloseTo(1, 3);
    expect(result.candidates[0]?.domain).toBe("comp-a.test");
    expect(result.candidates[0]!.sov).toBeGreaterThan(result.candidates[1]!.sov);
  });

  it("нормализует IDN и поддомены через PSL", () => {
    const result = aggregateCompetitors(
      [
        {
          query: "окна",
          organic: [
            {
              position: 1,
              url: "https://www.пример.рф/",
              host: "www.пример.рф",
              domain: null,
              title: "Наш сайт",
              snippet: null,
              highlights: [],
            },
            {
              position: 2,
              url: "https://sub.comp.test/",
              host: "sub.comp.test",
              domain: null,
              title: "Конкурент",
              snippet: null,
              highlights: [],
            },
          ],
        },
      ],
      "пример.рф",
    );
    expect(result.ourDomain).toBe("xn--e1afmkfd.xn--p1ai");
    expect(result.ourQueries).toEqual(["окна"]);
    expect(result.belowThreshold[0]?.domain).toBe("comp.test");
  });

  it("пустая выдача не даёт NaN", () => {
    const result = aggregateCompetitors([], "example.com");
    expect(result.totalVisibility).toBe(0);
    expect(result.candidates).toEqual([]);
    expect(result.ourQueries).toEqual([]);
  });
});

describe("createCompetitorDiscoveryHandler", () => {
  function storeWithProject() {
    const memory = createMemoryStore();
    const projectId = randomUUID();
    memory.state.projectDomains.set(projectId, "example.com");
    return { ...memory, projectId };
  }

  it("пишет кандидатов, позиции, снимок и manifest.competitors", async () => {
    const { store, state, projectId } = storeWithProject();
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId }),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = discoveryReport(state, job.runId);
    expect(report.ourDomain).toBe("example.com");
    expect(report.queries).toBe(3);
    expect(report.queriesChecked).toBe(3);
    expect(report.source).toBe("serp_discovery");
    expect(report.frequencyWeight).toBe(1);
    expect(report.candidates.map((entry) => entry.domain)).toEqual([
      "comp-a.test",
      "comp-b.test",
    ]);
    expect(report.belowThreshold.map((entry) => entry.domain).sort()).toEqual([
      "comp-c.test",
      "one-hit.test",
    ]);
    expect(report.notes.join(" ")).toContain("частот Wordstat");

    // Кандидаты в БД — только выше порога, статус candidate.
    expect(state.competitorCandidates.map((row) => row.domain)).toEqual([
      "comp-a.test",
      "comp-b.test",
    ]);
    expect(state.competitorCandidates.every((row) => row.status === "candidate")).toBe(true);

    // Позиции конкурентов: по строке на (фраза, домен), без нашего домена.
    expect(state.competitorPositions.length).toBe(7);
    expect(
      state.competitorPositions.some((row) => row.competitorDomain === "example.com"),
    ).toBe(false);

    expect(state.competitorSnapshots).toHaveLength(1);
    const snapshot = state.competitorSnapshots[0];
    expect(snapshot?.projectId).toBe(projectId);
    expect(snapshot?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(snapshot?.data).toMatchObject({ ourDomain: "example.com", frequencyWeight: 1 });
  });

  it("keywordSetId резолвится в фразы набора (сценарий competitors)", async () => {
    const { store, state, projectId } = storeWithProject();
    const setId = randomUUID();
    state.keywordRows.push(
      ...["seo audit", "seo services", "seo pricing"].map((phrase, index) => ({
        keywordId: `kw-${index + 1}`,
        setId,
        projectId,
        phrase,
        region: null,
        engine: null,
        deviceDefault: null,
      })),
    );
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId, keywordSetId: setId, queries: [] }),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = discoveryReport(state, job.runId);
    expect(report.queries).toBe(3);
    expect(report.queriesChecked).toBe(3);
    expect(report.candidates.map((entry) => entry.domain)).toEqual([
      "comp-a.test",
      "comp-b.test",
    ]);
  });

  it("keywordSetId без projectId — validation", async () => {
    const { store } = createMemoryStore();
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ keywordSetId: randomUUID(), queries: [] }),
    });
    // projectId в payload() есть, но наборов у «чужого» проекта нет → validation.
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("не повышает статус существующего кандидата и не трогает tracked", async () => {
    const { store, state, projectId } = storeWithProject();
    state.competitorCandidates.push({
      projectId,
      domain: "comp-a.test",
      status: "tracked",
      queriesSeen: 1,
    });
    state.projectCompetitors.set(projectId, [
      { domain: "manual.test", name: "Ручной", siteType: "shop" },
    ]);

    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId }),
    });
    await handler.handle(ctx);

    const compA = state.competitorCandidates.find((row) => row.domain === "comp-a.test");
    expect(compA?.status).toBe("tracked");
    // Подтверждённый человеком конкурент остаётся только в project_competitors.
    expect(state.projectCompetitors.get(projectId)?.map((row) => row.domain)).toEqual([
      "manual.test",
    ]);
  });

  it("trackedSetHash считается по подтверждённым доменам", async () => {
    const { store, state, projectId } = storeWithProject();
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId }),
    });
    await handler.handle(ctx);
    // Без подтверждённых конкурентов хэш пуст: сравнивать наборы не с чем.
    expect(discoveryReport(state, job.runId).trackedSetHash).toBeNull();

    state.projectCompetitors.set(projectId, [
      { domain: "b.test", name: null, siteType: null },
      { domain: "a.test", name: null, siteType: null },
    ]);
    const second = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId }),
    });
    await handler.handle(second.ctx);
    const hash = discoveryReport(state, second.job.runId).trackedSetHash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("недоступная выдача по всем фразам — source_unavailable", async () => {
    const { store, state, projectId } = storeWithProject();
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload({ projectId, queries: ["нет фикстуры"] }),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
    const report = discoveryReport(state, job.runId);
    expect(report.unavailable).toBe(1);
    expect(report.candidates).toEqual([]);
    expect(state.competitorCandidates).toEqual([]);
  });

  it("без домена проекта — validation", async () => {
    const { store } = createMemoryStore();
    const handler = createCompetitorDiscoveryHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "competitor_discovery",
      method: "cloud",
      payload: payload(),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser-lane без Playwright — engine_unavailable", async () => {
    const { store, projectId } = storeWithProject();
    const handler = createCompetitorDiscoveryHandler(store);
    const { ctx } = createTestContext({
      kind: "competitor_discovery",
      lane: "browser",
      method: "browser",
      payload: payload({ projectId }),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});

describe("analyzeCompetitorContentGaps", () => {
  it("uses only human-confirmed tracked domains for confirmed gaps", () => {
    const report = analyzeCompetitorContentGaps([
      { query: "seo audit", organic: organic([
        ["https://example.com/audit", 20],
        ["https://comp-a.test/audit", 1],
        ["https://one-hit.test/audit", 2],
      ]) },
      { query: "seo services", organic: organic([
        ["https://example.com/services", 1],
        ["https://comp-a.test/services", 2],
      ]) },
      { query: "seo pricing", organic: organic([
        ["https://comp-a.test/pricing", 4],
      ]) },
    ], "example.com", ["comp-a.test"]);

    expect(report.confirmed.map((gap) => gap.query)).toEqual(["seo audit", "seo pricing"]);
    expect(report.confirmed[0]).toMatchObject({
      competitorDomains: ["comp-a.test"],
      bestPosition: 1,
      confidence: 0.9,
      recommendedAction: "Создать или обновить страницу под запрос",
    });
    expect(report.confirmed[1]).toMatchObject({ bestPosition: 4, confidence: 0.75 });
    expect(report.candidates).toEqual([]);
  });

  it("keeps untracked domains as candidates and never auto-confirms them", () => {
    const report = analyzeCompetitorContentGaps([
      { query: "новый запрос", organic: organic([["https://comp-b.test/new", 3]]) },
    ], "example.com", []);

    expect(report.confirmed).toEqual([]);
    expect(report.candidates).toEqual([
      expect.objectContaining({
        query: "новый запрос",
        competitorDomains: ["comp-b.test"],
        confidence: 0.5,
      }),
    ]);
    expect(report.notes.join(" ")).toContain("tracked");
  });

  it("returns an honest empty result for empty SERP data", () => {
    expect(analyzeCompetitorContentGaps([], "example.com", ["comp-a.test"])).toEqual({
      confirmed: [],
      candidates: [],
      notes: [],
    });
  });
});
