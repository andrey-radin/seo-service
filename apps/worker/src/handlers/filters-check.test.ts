import { describe, expect, it } from "vitest";
import { createFiltersHandler, type FiltersReport } from "./filters-check";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";

/** F-T2-17 §17.4: панель признаков по сохранённым данным, без сети. */

const DAY_MS = 86_400_000;
const NOW = new Date("2026-03-31T12:00:00.000Z");
const PROJECT = "11111111-1111-4111-8111-111111111111";

const HTML = `<!doctype html><html lang="ru"><head><title>Страница</title></head>
<body><h1>Заголовок</h1><p>Обычный текст страницы без переспама и воды.</p></body></html>`;

function dayKey(offset: number): string {
  return new Date(NOW.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
}

function traffic(days: number, value: (offset: number) => number) {
  const rows: Array<{
    projectId: string;
    date: string;
    source: string;
    channel: string;
    sessions: number;
    users: number;
    goals: Record<string, number>;
  }> = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    rows.push({
      projectId: PROJECT,
      date: dayKey(-offset),
      source: "metrika",
      channel: "all",
      sessions: value(-offset),
      users: value(-offset),
      goals: {},
    });
  }
  return rows;
}

function impressions(days: number, value: (offset: number) => number) {
  const rows: Array<{ projectId: string; date: string; impressions: number; clicks: number }> = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    rows.push({
      projectId: PROJECT,
      date: dayKey(-offset),
      impressions: value(-offset),
      clicks: 0,
    });
  }
  return rows;
}

function reader(ref: string): Promise<string | null> {
  return Promise.resolve(ref === "page" ? HTML : null);
}

function reportOf(
  manifests: Map<string, Record<string, unknown>>,
  runId: string,
): FiltersReport {
  return manifests.get(runId)?.filters as FiltersReport;
}

function seedSite(store: ReturnType<typeof createMemoryStore>) {
  const { state } = store;
  state.crawlGraph = { runId: "crawl-run", pages: [], links: [] };
  state.projectDomains.set(PROJECT, "site.test");
  state.domainFacts.set("site.test", { domain: "site.test", iks: 0, checkedAt: NOW });
  seedPage(state, {
    url: "https://site.test/",
    evidenceRef: "page",
    meta: { contentType: "text/html" },
  });
  return store;
}

describe("filters_check handler (F-T2-17)", () => {
  it("пишет панель признаков, вердикт и TO DO", async () => {
    const store = seedSite(createMemoryStore());
    const { state } = store;
    state.trafficDaily.push(...traffic(56, (offset) => (offset < -27 ? 100 : 5)));
    state.webmasterDaily.push(...impressions(56, (offset) => (offset < -27 ? 100 : 5)));

    const { ctx, job } = createTestContext({
      kind: "filters_check",
      payload: { projectId: PROJECT, periodDays: 28 },
    });

    await createFiltersHandler(store.store, { readEvidenceHtml: reader, now: () => NOW }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.sourceRunId).toBe("crawl-run");
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0]?.url).toBeNull();
    expect(report.entries[0]?.verdict).toMatch(/^признаки: /);
    expect(report.entries[0]?.confidence).toBeGreaterThan(0);
    expect(report.entries[0]?.deduped).toBe(false);

    expect(state.filterChecks).toHaveLength(1);
    expect(state.filterChecks[0]).toMatchObject({ projectId: PROJECT, url: null });
    expect(state.filterChecks[0]!.confidence).toBeGreaterThan(0);
    expect(state.filterChecks[0]!.signals.triggered).toEqual(
      expect.arrayContaining(["traffic_drop", "iks_zero"]),
    );

    expect(state.todoTasks.size).toBeGreaterThan(0);
    expect(report.notes.join(" ")).toMatch(/панель признаков, а не диагноз/);
  });

  it("малый трафик не превращается в признак", async () => {
    const store = seedSite(createMemoryStore());
    store.state.trafficDaily.push(...traffic(56, (offset) => (offset < -27 ? 7 : 2)));

    const { ctx, job } = createTestContext({
      kind: "filters_check",
      payload: { projectId: PROJECT, periodDays: 28 },
    });

    await createFiltersHandler(store.store, { readEvidenceHtml: reader, now: () => NOW }).handle(ctx);

    const report = reportOf(store.state.manifests, job.runId);
    const entry = report.entries[0]!;
    const trafficSignal = entry.signals.find((signal) => signal.id === "traffic_drop");
    expect(trafficSignal?.status).toBe("insufficient_data");
    expect(trafficSignal?.detail).toMatch(/малый объём/);
    expect(entry.verdict).toMatch(/недостаточно данных/);
  });

  it("дедуп 7 дней: свежая проверка переиспользуется, а не дублируется", async () => {
    const store = seedSite(createMemoryStore());
    store.state.filterChecks.push({
      id: "existing-check",
      projectId: PROJECT,
      url: null,
      signals: { version: "1.0.0", signals: [], triggered: ["iks_zero"], coverage: 0.75 },
      verdict: "признаки: ИКС = 0 (уверенность 70%)",
      confidence: 70,
      baseline: {},
      checkedAt: new Date(NOW.getTime() - DAY_MS),
    });

    const { ctx, job } = createTestContext({
      kind: "filters_check",
      payload: { projectId: PROJECT, periodDays: 28 },
    });

    await createFiltersHandler(store.store, { readEvidenceHtml: reader, now: () => NOW }).handle(ctx);

    const report = reportOf(store.state.manifests, job.runId);
    expect(report.entries[0]?.deduped).toBe(true);
    expect(report.entries[0]?.checkId).toBe("existing-check");
    expect(report.entries[0]?.verdict).toBe("признаки: ИКС = 0 (уверенность 70%)");
    expect(store.state.filterChecks).toHaveLength(1);
    expect(store.state.todoTasks.size).toBe(0);
    expect(report.notes.join(" ")).toMatch(/дедуп 7 дней/);
  });

  it("с --urls пишет отдельную проверку на каждый URL", async () => {
    const store = seedSite(createMemoryStore());
    seedPage(store.state, {
      url: "https://site.test/a",
      evidenceRef: "page",
      meta: { contentType: "text/html" },
    });
    seedPage(store.state, {
      url: "https://site.test/b",
      evidenceRef: "page",
      meta: { contentType: "text/html" },
    });

    const { ctx, job } = createTestContext({
      kind: "filters_check",
      payload: {
        projectId: PROJECT,
        urls: ["https://site.test/a", "https://site.test/b"],
        periodDays: 28,
      },
    });

    await createFiltersHandler(store.store, { readEvidenceHtml: reader, now: () => NOW }).handle(ctx);

    const report = reportOf(store.state.manifests, job.runId);
    expect(report.entries.map((entry) => entry.url).sort()).toEqual([
      "https://site.test/a",
      "https://site.test/b",
    ]);
    expect(store.state.filterChecks).toHaveLength(2);
  });

  it("без краула не выдумывает текстовую часть, но панель не падает", async () => {
    const { store, state } = createMemoryStore();
    state.projectDomains.set(PROJECT, "site.test");
    state.domainFacts.set("site.test", { domain: "site.test", iks: 0, checkedAt: NOW });

    const { ctx, job } = createTestContext({
      kind: "filters_check",
      payload: { projectId: PROJECT, periodDays: 28 },
    });

    await createFiltersHandler(store, { readEvidenceHtml: reader, now: () => NOW }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.sourceRunId).toBeNull();
    expect(report.pages.total).toBe(0);
    expect(report.notes.join(" ")).toMatch(/нет краула/);
    expect(report.notes.join(" ")).toMatch(/ББ-текст и переоптимизация не оценены/);
  });

  it("browser lane честно engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "filters_check", lane: "browser" });

    await expect(
      createFiltersHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("без projectId — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "filters_check", payload: {} });

    await expect(
      createFiltersHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).rejects.toMatchObject({ code: "validation" });
  });
});
