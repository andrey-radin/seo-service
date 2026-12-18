import { describe, expect, it } from "vitest";
import type { AiCheckRecord, AiCheckSource } from "@seo/db";
import {
  createNeuroAggregateHandler,
  type NeuroAggregateReport,
} from "./neuro-aggregate";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-19 §13.5–13.9: дневной агрегат базы — фикстуры, без сети. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SET_ID = "set-1";
const NOW = new Date("2026-03-31T12:00:00.000Z");

function seedSet(state: MemoryStoreState): void {
  state.neuroPromptSets.push({
    id: SET_ID,
    projectId: PROJECT,
    name: "Основной",
    brand: "SEO-center",
    domain: "SEO-center",
    competitors: ["Аврора"],
    region: "213",
    language: "ru",
  });
  state.neuroPrompts.push(
    { id: "prompt-1", setId: SET_ID, text: "кто делает seo", intentName: null, variations: [], intentTag: null, priority: 0, status: "active" },
    { id: "prompt-2", setId: SET_ID, text: "seo агентство", intentName: null, variations: [], intentTag: null, priority: 1, status: "active" },
  );
}

function source(domain: string, position: number): AiCheckSource {
  return { url: `https://${domain}/page`, domain, position };
}

function check(overrides: Partial<AiCheckRecord> = {}): AiCheckRecord {
  return {
    promptId: "prompt-1",
    engine: "yandex",
    region: "213",
    checkedAt: new Date("2026-03-31T10:00:00.000+03:00"),
    answerRef: null,
    screenshotRef: null,
    answerText: null,
    sources: [],
    brandMentions: { count: 0, positions: [] },
    competitorMentions: {},
    fanoutQueries: [],
    siteCited: false,
    siteSourcePosition: null,
    status: "ok",
    sessionId: null,
    ...overrides,
  };
}

function push(state: MemoryStoreState, record: AiCheckRecord): void {
  state.aiChecks.push({
    ...record,
    id: `check-${state.aiChecks.length + 1}`,
    checkedAt: record.checkedAt ?? NOW,
  });
}

function reportOf(state: MemoryStoreState, runId: string): NeuroAggregateReport {
  return state.manifests.get(runId)?.neuroMetrics as NeuroAggregateReport;
}

describe("neuro_aggregate handler (F-T2-19)", () => {
  it("считает метрики по ok, GEO Rank по базе проекта и пишет строки", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSet(state);

    // Старая проверка вне дня агрегата: попадает только в знаменатель GEO Rank.
    push(state, {
      ...check({
        checkedAt: new Date("2026-02-10T10:00:00.000+03:00"),
        sources: [source("habr.com", 1), source("habr.com", 2)],
      }),
    });

    push(state, {
      ...check({
        brandMentions: { count: 2, positions: [1, 3] },
        siteCited: true,
        siteSourcePosition: 1,
        sources: [source("SEO-center", 1), source("habr.com", 2)],
        competitorMentions: { Аврора: { count: 1 } },
      }),
    });
    push(state, {
      ...check({
        promptId: "prompt-2",
        competitorMentions: { Аврора: { count: 1 } },
      }),
    });
    push(state, { ...check({ promptId: "prompt-2", status: "login_required" }) });
    push(state, {
      ...check({
        engine: "perplexity",
        brandMentions: { count: 1, positions: [1] },
      }),
    });

    const { ctx, job } = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
    });

    await createNeuroAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.date).toBe("2026-03-31");
    expect(report.baseSize).toBe(5);
    expect(report.totals).toMatchObject({
      checked: 4,
      ok: 3,
      mentionRate: 0.6667,
      citationRate: 0.3333,
      citationCount: 1,
      geoRank: 33.33,
    });

    const yandex = report.sets[0]?.metrics.find((metric) => metric.engine === "yandex");
    expect(yandex).toMatchObject({
      promptsChecked: 2,
      mentionRate: 0.5,
      citationRate: 0.5,
      avgSourcePosition: 1,
      sov: 0.3333,
      sovTracked: 0.3333,
      geoRank: 33.33,
      baseSize: 5,
    });
    expect(report.sets[0]?.checked).toBe(4);
    expect(report.sets[0]?.ok).toBe(3);

    // Строки записаны в neuro_metrics_daily по движкам.
    expect(state.neuroMetrics).toHaveLength(2);
    const saved = state.neuroMetrics.find((row) => row.engine === "yandex");
    expect(saved).toMatchObject({
      projectId: PROJECT,
      setId: SET_ID,
      date: "2026-03-31",
      promptsChecked: 2,
      mentionRate: 0.5,
    });
    expect(report.notes.join(" ")).toMatch(/нашей базе проверок/);
  });

  it("intent_mention_rate считается по имени интента промпта, а не по движку", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSet(state);
    for (const prompt of state.neuroPrompts) prompt.intentName = "выбор подрядчика";
    push(state, check({ promptId: "prompt-1", brandMentions: { count: 1, positions: [1] } }));
    push(state, check({ promptId: "prompt-2" }));

    const { ctx } = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
    });
    await createNeuroAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    const yandex = state.neuroMetrics.find((row) => row.engine === "yandex");
    // Один интент на два промпта: 1 упоминание из 2 ok-проверок.
    expect(yandex?.intentMentionRate).toBe(0.5);
  });

  it("повторный расчёт за ту же дату перезаписывает строку, а не плодит копии", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSet(state);
    push(state, check({ brandMentions: { count: 1, positions: [1] } }));

    const handler = createNeuroAggregateHandler(store.store, { now: () => NOW });
    const first = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
    });
    await handler.handle(first.ctx);
    expect(state.neuroMetrics).toHaveLength(1);

    push(state, check({ brandMentions: { count: 1, positions: [1] } }));
    const second = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
    });
    await handler.handle(second.ctx);

    expect(state.neuroMetrics).toHaveLength(1);
    expect(state.neuroMetrics[0]?.promptsChecked).toBe(2);
    expect(state.neuroMetrics[0]?.mentionRate).toBe(1);
  });

  it("динамика считается к прошлому дню и честно молчит при первом агрегате", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSet(state);

    push(state, {
      ...check({
        checkedAt: new Date("2026-03-30T10:00:00.000+03:00"),
        brandMentions: { count: 1, positions: [1] },
      }),
    });
    push(state, {
      ...check({
        checkedAt: new Date("2026-03-30T11:00:00.000+03:00"),
        promptId: "prompt-2",
      }),
    });
    push(state, {
      ...check({
        checkedAt: new Date("2026-03-31T10:00:00.000+03:00"),
        brandMentions: { count: 2, positions: [1, 2] },
      }),
    });
    push(state, {
      ...check({
        checkedAt: new Date("2026-03-31T11:00:00.000+03:00"),
        promptId: "prompt-2",
        brandMentions: { count: 1, positions: [1] },
      }),
    });

    const handler = createNeuroAggregateHandler(store.store, { now: () => NOW });
    const day1 = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID, date: "2026-03-30" },
    });
    await handler.handle(day1.ctx);
    const firstReport = reportOf(state, day1.job.runId);
    expect(firstReport.sets[0]?.previousDate).toBeNull();
    expect(firstReport.sets[0]?.dynamics[0]?.mentionRateDelta).toBeNull();
    expect(firstReport.notes.join(" ")).toMatch(/прошлых агрегатов нет/);

    const day2 = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID, date: "2026-03-31" },
    });
    await handler.handle(day2.ctx);
    const secondReport = reportOf(state, day2.job.runId);
    expect(secondReport.sets[0]?.previousDate).toBe("2026-03-30");
    expect(secondReport.sets[0]?.dynamics[0]).toMatchObject({
      engine: "yandex",
      mentionRateDelta: 0.5,
      citationRateDelta: 0,
    });
  });

  it("все проверки неуспешны — строки с «н/д», а не нулями", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSet(state);
    push(state, check({ status: "captcha" }));
    push(state, check({ status: "unavailable" }));

    const { ctx, job } = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
    });
    await createNeuroAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.totals.mentionRate).toBeNull();
    expect(report.totals.citationRate).toBeNull();
    expect(report.totals.geoRank).toBeNull();
    expect(report.sets[0]?.metrics[0]).toMatchObject({
      promptsChecked: 0,
      mentionRate: null,
      citationRate: null,
    });
    expect(state.neuroMetrics[0]?.mentionRate).toBeNull();
    expect(report.notes.join(" ")).toMatch(/нет успешных проверок/);
  });

  it("без наборов промптов падает validation, а не пишет пустой агрегат", async () => {
    const store = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT },
    });

    await expect(
      createNeuroAggregateHandler(store.store, { now: () => NOW }).handle(ctx),
    ).rejects.toMatchObject({ code: "validation" });
    expect(store.state.neuroMetrics).toHaveLength(0);
  });

  it("include a separate bot-access and llms.txt status from the run manifest", async () => {
    const store = createMemoryStore();
    seedSet(store.state);
    const { ctx, job } = createTestContext({
      kind: "neuro_aggregate",
      payload: { projectId: PROJECT, promptSetId: SET_ID },
      manifest: {
        aiBotAccess: {
          robotsFound: true,
          allowedCount: 20,
          blockedCount: 1,
          llmsTxt: { found: true, valid: true },
          llmsTxtCoverage: { crawlUrls: 3, listed: 2, missing: 1 },
        },
      },
    });

    await createNeuroAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    expect(reportOf(store.state, job.runId).botAccess).toMatchObject({
      robotsFound: true,
      allowedCount: 20,
      blockedCount: 1,
      llmsTxt: { found: true, valid: true },
      llmsTxtCoverage: { crawlUrls: 3, listed: 2, missing: 1 },
    });
  });
});
