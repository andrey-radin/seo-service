import { describe, expect, it } from "vitest";
import { buildTaskKey } from "@seo/core";
import type { CrawlGraphRow, PositionSnapshotRow } from "@seo/db";
import { CANNIBALIZATION_LIMITS, createCannibalizationHandler, type CannibalizationReport } from "./cannibalization";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-07: каннибализация и перелинковка на данных в памяти, без сети. */

const NOW = new Date("2026-11-20T00:00:00Z");
const PROJECT = "11111111-1111-4111-8111-111111111111";

function snapshot(overrides: Partial<PositionSnapshotRow> = {}): PositionSnapshotRow {
  return {
    keywordId: "kw-1",
    phrase: "купить котёл",
    date: "2026-11-19",
    engine: "yandex",
    region: "213",
    device: "desktop",
    organicPosition: 2,
    rankingUrl: "https://example.com/a",
    ourUrls: ["https://example.com/a"],
    status: "found",
    ...overrides,
  };
}

function reportOf(state: ReturnType<typeof createMemoryStore>["state"], runId: string): CannibalizationReport {
  const report = state.manifests.get(runId)?.cannibalization;
  if (!report) throw new Error("manifest.cannibalization пуст");
  return report as CannibalizationReport;
}

function context(payload: Record<string, unknown>, lane: "service" | "browser" = "service") {
  return createTestContext({
    kind: "cannibalization",
    lane,
    method: lane === "browser" ? "browser" : "cloud",
    payload,
  });
}

describe("cannibalization: конфликты", () => {
  it("multi_url: пишет конфликт, TO DO и manifest", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [
      snapshot({
        ourUrls: ["https://example.com/a", "https://example.com/b"],
        organicPosition: 2,
      }),
    ];
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT, windowDays: 28 });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.counts.multiUrl).toBe(1);
    expect(report.conflicts[0]?.kind).toBe("multi_url");
    expect(report.todo.total).toBe(1);
    expect(report.todo.persisted).toBe(1);
    expect(result?.completeness).toBe(1);

    const task = [...memory.state.todoTasks.values()][0];
    expect(task?.ruleId).toBe("cannibalization:multi_url");
    expect(task?.scope).toBe("url_group");
    expect(task?.scopeRef).toBe("kw-1");
    expect(task?.affected).toEqual(["https://example.com/a", "https://example.com/b"]);
    expect(task?.status).toBe("open");
  });

  it("ranking_switch: ≥3 смены дают конфликт и задачу", async () => {
    const memory = createMemoryStore();
    const dates = ["2026-11-10", "2026-11-12", "2026-11-15", "2026-11-19"];
    const urls = ["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/a"];
    memory.state.positionSnapshots = dates.map((date, index) =>
      snapshot({ date, rankingUrl: urls[index]!, ourUrls: [urls[index]!] }),
    );
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.counts.rankingSwitch).toBe(1);
    const task = [...memory.state.todoTasks.values()][0];
    expect(task?.ruleId).toBe("cannibalization:ranking_switch");
  });

  it("multi_target: конфликт critical, правило отдельное", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [snapshot()];
    memory.state.keywordTargets = [
      { keywordId: "kw-1", phrase: "купить котёл", url: "https://example.com/a", isPrimary: true },
      { keywordId: "kw-1", phrase: "купить котёл", url: "https://example.com/b", isPrimary: false },
    ];
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.counts.multiTarget).toBe(1);
    expect(report.conflicts.find((item) => item.kind === "multi_target")?.severity).toBe("critical");
    const task = [...memory.state.todoTasks.values()][0];
    expect(task?.ruleId).toBe("cannibalization:multi_target");
    expect(task?.affected).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  it("пустые данные — не ошибка, но completeness 0 и причина в notes", async () => {
    const memory = createMemoryStore();
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(result?.completeness).toBe(0);
    expect(report.conflicts).toHaveLength(0);
    expect(report.notes.join(" ")).toContain("нет срезов позиций");
    expect(report.notes.join(" ")).toContain("keyword_targets");
  });

  it("срезы старше окна не участвуют", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [
      snapshot({ date: "2026-09-01", ourUrls: ["https://example.com/a", "https://example.com/b"] }),
    ];
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT, windowDays: 28 });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.snapshotsScanned).toBe(0);
    expect(report.conflicts).toHaveLength(0);
  });
});

describe("cannibalization: перелинковка", () => {
  const graph: CrawlGraphRow = {
    runId: "run-crawl",
    pages: [
      { url: "https://example.com/", title: "Главная" },
      { url: "https://example.com/a", title: "Страница A" },
      { url: "https://example.com/orphan", title: "Забытая" },
    ],
    links: [{ src: "https://example.com/", dst: "https://example.com/a", anchor: "A", internal: true }],
  };

  it("строит рекомендации по графу краула", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [snapshot({ rankingUrl: "https://example.com/orphan" })];
    memory.state.crawlGraph = graph;
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.linkingRunId).toBe("run-crawl");
    expect(report.linking).not.toBeNull();
    expect(report.linking?.orphans).toContain("https://example.com/orphan");
    expect(report.linking?.recommendations.length).toBeGreaterThan(0);
  });

  it("без краула — linking null и честная пометка", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [snapshot()];
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.linking).toBeNull();
    expect(report.linkingRunId).toBeNull();
    expect(report.notes.join(" ")).toContain("краул не найден");
  });
});

describe("cannibalization: lifecycle и границы", () => {
  it("закрытая задача переоткрывается при повторном обнаружении", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [
      snapshot({ ourUrls: ["https://example.com/a", "https://example.com/b"] }),
    ];
    const taskKey = buildTaskKey({
      ruleId: "cannibalization:multi_url",
      scope: "url_group",
      scopeRef: "kw-1",
    });
    memory.state.todoTasks.set(`${PROJECT}|${taskKey}`, {
      projectId: PROJECT,
      taskKey,
      sourceKind: "cannibalization",
      sourceRef: "kw-1",
      ruleId: "cannibalization:multi_url",
      scope: "url_group",
      scopeRef: "kw-1",
      titleRu: "старый заголовок",
      impact: 7,
      effort: 4,
      priority: 70,
      affected: ["https://example.com/a"],
      status: "done",
      firstSeenRun: "run-old",
      lastSeenRun: "run-old",
    });

    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx } = context({ projectId: PROJECT });
    await handler.handle(ctx);

    const task = memory.state.todoTasks.get(`${PROJECT}|${taskKey}`);
    expect(task?.status).toBe("open");
    expect(task?.firstSeenRun).toBe("run-old");
    expect(task?.titleRu).not.toBe("старый заголовок");
  });

  it("ignored не перетирается автоматикой", async () => {
    const memory = createMemoryStore();
    memory.state.positionSnapshots = [
      snapshot({ ourUrls: ["https://example.com/a", "https://example.com/b"] }),
    ];
    const taskKey = buildTaskKey({
      ruleId: "cannibalization:multi_url",
      scope: "url_group",
      scopeRef: "kw-1",
    });
    memory.state.todoTasks.set(`${PROJECT}|${taskKey}`, {
      projectId: PROJECT,
      taskKey,
      sourceKind: "cannibalization",
      sourceRef: "kw-1",
      ruleId: "cannibalization:multi_url",
      scope: "url_group",
      scopeRef: "kw-1",
      titleRu: "t",
      impact: 7,
      effort: 4,
      priority: 70,
      affected: [],
      status: "ignored",
      firstSeenRun: "run-old",
      lastSeenRun: "run-old",
    });

    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx } = context({ projectId: PROJECT });
    await handler.handle(ctx);

    expect(memory.state.todoTasks.get(`${PROJECT}|${taskKey}`)?.status).toBe("ignored");
  });

  it("браузерная джоба честно не реализована", async () => {
    const memory = createMemoryStore();
    const handler = createCannibalizationHandler(memory.store, {});
    const { ctx } = context({ projectId: PROJECT }, "browser");
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("без projectId — validation", async () => {
    const memory = createMemoryStore();
    const handler = createCannibalizationHandler(memory.store, {});
    const { ctx } = context({});
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("окно зажимается в границы §F-T2-07", async () => {
    const memory = createMemoryStore();
    const handler = createCannibalizationHandler(memory.store, { now: () => NOW });
    const { ctx, job } = context({ projectId: PROJECT, windowDays: 10_000 });
    await handler.handle(ctx);
    expect(reportOf(memory.state, job.runId).windowDays).toBe(CANNIBALIZATION_LIMITS.maxWindowDays);
  });
});
