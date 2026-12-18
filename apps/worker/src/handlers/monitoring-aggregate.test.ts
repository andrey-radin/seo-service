import { describe, expect, it } from "vitest";
import {
  createMonitoringAggregateHandler,
  positionLines,
  type MonitoringSnapshot,
} from "./monitoring-aggregate";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-20 §12.4: снапшот мониторинга из БД — фикстуры, без сети. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-03-31T12:00:00.000Z");

function seed(state: MemoryStoreState): void {
  state.trafficDaily.push(
    {
      projectId: PROJECT,
      date: "2026-03-30",
      source: "metrika",
      channel: "organic",
      sessions: 120,
      users: 100,
      goals: {},
    },
    {
      projectId: PROJECT,
      date: "2026-03-31",
      source: "metrika",
      channel: "organic",
      sessions: 130,
      users: 110,
      goals: {},
    },
    {
      projectId: PROJECT,
      date: "2026-03-31",
      source: "gsc",
      channel: "organic",
      sessions: 40,
      users: 35,
      goals: {},
    },
  );
  state.webmasterDaily.push({
    projectId: PROJECT,
    date: "2026-03-31",
    impressions: 1_000,
    clicks: 100,
  });
  state.positionSnapshots.push(
    {
      keywordId: "kw-1",
      phrase: "seo агентство",
      date: "2026-03-24",
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition: 5,
      rankingUrl: "https://SEO-center/seo",
      ourUrls: ["https://SEO-center/seo"],
      status: "found",
    },
    {
      keywordId: "kw-1",
      phrase: "seo агентство",
      date: "2026-03-31",
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition: 3,
      rankingUrl: "https://SEO-center/seo",
      ourUrls: ["https://SEO-center/seo"],
      status: "found",
    },
    {
      keywordId: "kw-2",
      phrase: "продвижение сайтов",
      date: "2026-03-24",
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition: 2,
      rankingUrl: "https://SEO-center/",
      ourUrls: ["https://SEO-center/"],
      status: "found",
    },
    {
      keywordId: "kw-2",
      phrase: "продвижение сайтов",
      date: "2026-03-31",
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition: 7,
      rankingUrl: "https://SEO-center/",
      ourUrls: ["https://SEO-center/"],
      status: "found",
    },
    {
      keywordId: "kw-3",
      phrase: "аудит сайта",
      date: "2026-03-31",
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition: null,
      rankingUrl: null,
      ourUrls: [],
      status: "not_found",
    },
  );
  state.filterChecks.push({
    id: "filter-1",
    projectId: PROJECT,
    url: "https://SEO-center/",
    signals: { traffic_drop: { value: true }, spam: { value: false } },
    verdict: "рисков не найдено",
    confidence: 80,
    baseline: {},
    checkedAt: new Date("2026-03-30T10:00:00.000Z"),
  });
  state.neuroMetrics.push({
    id: "metric-1",
    projectId: PROJECT,
    setId: "set-1",
    engine: "yandex",
    date: "2026-03-31",
    promptsChecked: 5,
    mentionRate: 0.4,
    citationRate: 0.2,
    avgSourcePosition: 2,
    sov: 0.3,
    sovTracked: 0.3,
    geoRank: 40,
    baseSize: 50,
    breakdown: {},
    trackedSetHash: "aaaa",
  });
}

function snapshotOf(state: MemoryStoreState, runId: string): MonitoringSnapshot {
  return state.manifests.get(runId)?.monitoring as MonitoringSnapshot;
}

describe("monitoring_aggregate handler (F-T2-20)", () => {
  it("собирает снапшот из БД и манифеста прогона", async () => {
    const store = createMemoryStore();
    seed(store.state);

    const { ctx, job } = createTestContext({
      kind: "monitoring_aggregate",
      payload: { projectId: PROJECT, periodDays: 28 },
      manifest: {
        indexCheck: {
          source: "webmaster",
          urlCount: 3,
          indexed: 1,
          notIndexed: 0,
          unknown: 2,
          rows: [
            {
              url: "https://SEO-center/",
              source: "webmaster",
              status: "unknown",
              approximate: false,
              error: "нет статуса URL",
            },
          ],
        },
        serp: [
          { query: "seo агентство", status: "found" },
          { query: "продвижение сайтов", status: "unavailable" },
        ],
        trafficSync: { status: "unavailable", notes: ["импорт трафика по API не выполняется"] },
      },
    });

    await createMonitoringAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    const snapshot = snapshotOf(store.state, job.runId);
    expect(snapshot.from).toBe("2026-03-03");
    expect(snapshot.to).toBe("2026-03-31");
    expect(snapshot.positions).toMatchObject({ total: 3, found: 2, improved: 1, worsened: 1 });
    expect(snapshot.positions.lines.find((line) => line.phrase === "seo агентство")).toMatchObject({
      position: 3,
      previousPosition: 5,
      previousDate: "2026-03-24",
    });
    expect(snapshot.traffic).toMatchObject({ days: 3, sessions: 290, users: 245 });
    expect(snapshot.traffic.bySource).toEqual([
      { source: "gsc", sessions: 40, users: 35 },
      { source: "metrika", sessions: 250, users: 210 },
    ]);
    expect(snapshot.webmaster).toMatchObject({
      days: 1,
      impressions: 1_000,
      clicks: 100,
      ctr: 0.1,
    });
    expect(snapshot.index).toMatchObject({ source: "webmaster", indexed: 1, unknown: 2 });
    expect(snapshot.filters.checks).toBe(1);
    expect(snapshot.filters.verdicts).toEqual([{ verdict: "рисков не найдено", count: 1 }]);
    expect(snapshot.filters.entries[0]?.signals).toEqual(["traffic_drop", "spam"]);
    expect(snapshot.neuro).toHaveLength(1);
    expect(snapshot.neuro[0]).toMatchObject({ engine: "yandex", mentionRate: 0.4, geoRank: 40 });
    expect(snapshot.sources.serp).toEqual({ queries: 2, unavailable: 1 });
    expect(snapshot.sources.trafficSync.status).toBe("unavailable");
    expect(snapshot.notes.join(" ")).toMatch(/SERP-источник недоступен для 1 из 2/);
    expect(snapshot.notes.join(" ")).toMatch(/импорт трафика по API не выполняется/);
    expect(snapshot.notes.join(" ")).not.toMatch(/трафика в базе нет/);
  });

  it("пустая база даёт нули и пометки «н/д», а не выдуманные данные", async () => {
    const store = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "monitoring_aggregate",
      payload: { projectId: PROJECT, periodDays: 7 },
    });

    await createMonitoringAggregateHandler(store.store, { now: () => NOW }).handle(ctx);

    const snapshot = snapshotOf(store.state, job.runId);
    expect(snapshot.positions).toMatchObject({ total: 0, found: 0, improved: 0, worsened: 0 });
    expect(snapshot.traffic.days).toBe(0);
    expect(snapshot.traffic.bySource).toEqual([]);
    expect(snapshot.webmaster.ctr).toBeNull();
    expect(snapshot.index).toBeNull();
    expect(snapshot.filters.checks).toBe(0);
    expect(snapshot.neuro).toEqual([]);
    const notes = snapshot.notes.join(" ");
    expect(notes).toMatch(/трафика в базе нет/);
    expect(notes).toMatch(/показов Вебмастера нет/);
    expect(notes).toMatch(/позиций в базе нет/);
    expect(notes).toMatch(/шаг индексации не дал данных/);
    expect(notes).toMatch(/проверок фильтров за период нет/);
    expect(notes).toMatch(/нейро-метрик за период нет/);
  });

  it("без projectId падает validation", async () => {
    const store = createMemoryStore();
    const { ctx } = createTestContext({ kind: "monitoring_aggregate", payload: {} });

    await expect(
      createMonitoringAggregateHandler(store.store, { now: () => NOW }).handle(ctx),
    ).rejects.toMatchObject({ code: "validation" });
    expect(store.state.manifests.size).toBe(0);
  });
});

describe("positionLines", () => {
  it("берёт последний срез и предыдущий по дате, а не по порядку массива", () => {
    const lines = positionLines([
      {
        keywordId: "kw",
        phrase: "фраза",
        date: "2026-03-31",
        engine: "yandex",
        region: "213",
        device: "desktop",
        organicPosition: 4,
        rankingUrl: null,
        ourUrls: [],
        status: "found",
      },
      {
        keywordId: "kw",
        phrase: "фраза",
        date: "2026-03-20",
        engine: "yandex",
        region: "213",
        device: "desktop",
        organicPosition: 9,
        rankingUrl: null,
        ourUrls: [],
        status: "found",
      },
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      date: "2026-03-31",
      position: 4,
      previousDate: "2026-03-20",
      previousPosition: 9,
    });
  });
});
