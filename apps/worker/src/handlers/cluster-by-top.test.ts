import { describe, expect, it } from "vitest";
import type { SerpFixtureMap } from "@seo/serp";
import type { WordstatFrequencyRow } from "@seo/db";
import {
  CLUSTER_BY_TOP_LIMITS,
  bestFrequencies,
  createClusterByTopHandler,
  type ClusterByTopReport,
} from "./cluster-by-top";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-08: кластеризация по ТОП на фикстурах, без сети. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
const SET = "33333333-3333-4333-8333-333333333333";

const TOP_A = ["https://a.test/1", "https://b.test/1", "https://c.test/1", "https://d.test/1"];
const TOP_B = ["https://a.test/1", "https://b.test/1", "https://c.test/1", "https://e.test/1"];
const TOP_C = ["https://x.test/1", "https://y.test/1", "https://z.test/1", "https://w.test/1"];

function organic(urls: readonly string[]) {
  return urls.map((url) => ({ url, title: url }));
}

function fixturesFor(entries: Record<string, readonly string[]>): SerpFixtureMap {
  return Object.fromEntries(
    Object.entries(entries).map(([query, urls]) => [
      `yandex|213|desktop|${query}`,
      { organic: organic(urls) },
    ]),
  );
}

function seedKeywords(
  state: MemoryStoreState,
  phrases: readonly string[],
  options: { projectId?: string; setId?: string } = {},
): void {
  const projectId = options.projectId ?? PROJECT;
  const setId = options.setId ?? SET;
  state.keywordRows.push(
    ...phrases.map((phrase, index) => ({
      keywordId: `kw-${index + 1}`,
      setId,
      projectId,
      phrase,
      region: null,
      engine: null,
      deviceDefault: null,
    })),
  );
}

function reportOf(state: MemoryStoreState, runId: string): ClusterByTopReport {
  const report = state.manifests.get(runId)?.clusterByTop;
  if (!report) throw new Error("manifest.clusterByTop пуст");
  return report as ClusterByTopReport;
}

function context(payload: Record<string, unknown> = {}, lane: "service" | "browser" = "service") {
  return createTestContext({
    kind: "cluster_by_top",
    lane,
    method: lane === "browser" ? "browser" : "cloud",
    payload: {
      projectId: PROJECT,
      keywordSetId: SET,
      region: "213",
      device: "desktop",
      engine: "yandex",
      method: "soft",
      threshold: 3,
      depth: 10,
      ...payload,
    },
  });
}

describe("bestFrequencies (§17.1)", () => {
  const row = (
    phrase: string,
    freqType: string,
    shows: number,
    collectedAt = "2026-11-01T00:00:00Z",
  ): WordstatFrequencyRow => ({
    phrase,
    region: "213",
    freqType,
    shows,
    collectedAt: new Date(collectedAt),
  });

  it("предпочитает точную частоту базовой", () => {
    const map = bestFrequencies([row("котёл", "base", 5_000), row("котёл", "exact", 120)]);
    expect(map.get("котёл")).toBe(120);
  });

  it("при равном типе берёт самую свежую запись", () => {
    const map = bestFrequencies([
      row("котёл", "exact", 100, "2026-10-01T00:00:00Z"),
      row("котёл", "exact", 140, "2026-11-01T00:00:00Z"),
    ]);
    expect(map.get("котёл")).toBe(140);
  });

  it("фраза сравнивается регистронезависимо", () => {
    const map = bestFrequencies([row("Котёл", "exact", 90)]);
    expect(map.get("котёл")).toBe(90);
  });
});

describe("cluster_by_top: кластеры", () => {
  it("soft объединяет фразы с пересечением TOP ≥ threshold и пишет кластеры", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["купить котёл", "котёл купить", "котёл цена"]);
    memory.state.wordstatFrequencies = [
      { phrase: "купить котёл", region: "213", freqType: "exact", shows: 100, collectedAt: new Date("2026-11-01") },
      { phrase: "котёл купить", region: "213", freqType: "exact", shows: 500, collectedAt: new Date("2026-11-01") },
    ];
    const fixtures = fixturesFor({
      "купить котёл": TOP_A,
      "котёл купить": TOP_B,
      "котёл цена": TOP_C,
    });
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context();

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(result?.completeness).toBe(1);
    expect(report.phrases).toBe(3);
    expect(report.withTop).toBe(3);
    expect(report.status).toBe("complete");
    expect(report.clusters).toHaveLength(2);

    const merged = report.clusters.find((cluster) => cluster.keywordIds.length === 2);
    expect(merged).toBeDefined();
    // Лидер — по частоте Wordstat, а не по алфавиту.
    expect(merged?.leaderPhrase).toBe("котёл купить");
    expect(merged?.frequency).toBe(500);
    expect(merged?.mainUrl).toBe(TOP_B[0]);

    // В БД: два кластера и три элемента, все clustered.
    expect(report.persisted).toEqual({ clusters: 2, items: 3 });
    expect(memory.state.clusters).toHaveLength(2);
    expect(memory.state.clusters.every((cluster) => cluster.status === "complete")).toBe(true);
    expect(memory.state.clusterItems).toHaveLength(3);
    expect(memory.state.clusterItems.every((item) => item.status === "clustered")).toBe(true);
  });

  it("hard дополнительно требует общий TOP-1", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a", "b"]);
    const fixtures = fixturesFor({
      a: ["https://same.test/1", "https://b.test/1", "https://c.test/1"],
      b: ["https://other.test/1", "https://same.test/1", "https://b.test/1", "https://c.test/1"],
    });
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context({ method: "hard" });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.method).toBe("hard");
    expect(report.clusters).toHaveLength(2);
  });

  it("порог выше пересечения — фразы остаются разными кластерами", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a", "b"]);
    const fixtures = fixturesFor({ a: TOP_A, b: TOP_B });
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context({ threshold: 4 });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.clusters).toHaveLength(2);
    expect(report.status).toBe("complete");
  });
});

describe("cluster_by_top: partial и bucket unclustered", () => {
  it("фраза без выдачи уходит в unclustered, статус partial", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["есть топ", "нет топа"]);
    const fixtures: SerpFixtureMap = {
      "yandex|213|desktop|есть топ": { organic: organic(TOP_A) },
      "yandex|213|desktop|нет топа": {
        failure: { reason: "captcha", error: "капча" },
      },
    };
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context();

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(result?.completeness).toBe(0.5);
    expect(report.status).toBe("partial");
    expect(report.unavailable).toBe(1);
    expect(report.withTop).toBe(1);
    expect(report.unclustered).toEqual(["нет топа"]);
    expect(report.notes.join(" ")).toContain("bucket unclustered");

    const bucket = memory.state.clusters.find((cluster) => cluster.status === "partial");
    expect(bucket).toBeDefined();
    expect(bucket?.threshold).toBeNull();
    const bucketItems = memory.state.clusterItems.filter(
      (item) => item.clusterId === bucket?.id,
    );
    expect(bucketItems).toHaveLength(1);
    expect(bucketItems[0]).toMatchObject({ keywordId: "kw-2", status: "unclustered" });
  });

  it("выдача недоступна по всем фразам — честная ошибка source_unavailable", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a", "b"]);
    const fixtures: SerpFixtureMap = {
      "yandex|213|desktop|a": { failure: { reason: "rate_limited", error: "квота" } },
      "yandex|213|desktop|b": { failure: { reason: "rate_limited", error: "квота" } },
    };
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context();

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
    expect(memory.state.manifests.get(job.runId)?.clusterByTop).toBeUndefined();
    expect(memory.state.clusters).toHaveLength(0);
  });
});

describe("cluster_by_top: кэш и повторный прогон", () => {
  it("повторный прогон берёт выдачи из кэша 24ч", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a", "b"]);
    const fixtures = fixturesFor({ a: TOP_A, b: TOP_B });
    const handler = createClusterByTopHandler(memory.store, { fixtures });

    const first = context();
    await handler.handle(first.ctx);
    expect(reportOf(memory.state, first.job.runId).cached).toBe(0);

    const second = context();
    await handler.handle(second.ctx);
    const report = reportOf(memory.state, second.job.runId);
    expect(report.cached).toBe(2);
    expect(report.notes.join(" ")).toContain("из кэша 24ч");
    // Кэш не дублируется: по одной строке на запрос.
    expect(memory.state.serpCache).toHaveLength(2);
  });

  it("повторный прогон заменяет кластеры, а не плодит дубли", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a", "b"]);
    const fixtures = fixturesFor({ a: TOP_A, b: TOP_B });
    const handler = createClusterByTopHandler(memory.store, { fixtures });

    await handler.handle(context().ctx);
    expect(memory.state.clusters).toHaveLength(1);
    await handler.handle(context().ctx);
    expect(memory.state.clusters).toHaveLength(1);
    expect(memory.state.clusterItems).toHaveLength(2);
  });
});

describe("cluster_by_top: валидация и границы", () => {
  it("без projectId — validation", async () => {
    const memory = createMemoryStore();
    const handler = createClusterByTopHandler(memory.store, {});
    const { ctx } = context({ projectId: "" });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("набор другого проекта не читается", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a"], { projectId: OTHER_PROJECT });
    const handler = createClusterByTopHandler(memory.store, { fixtures: fixturesFor({ a: TOP_A }) });
    const { ctx } = context();
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("пустой набор — validation", async () => {
    const memory = createMemoryStore();
    const handler = createClusterByTopHandler(memory.store, { fixtures: fixturesFor({ a: TOP_A }) });
    const { ctx } = context();
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("браузерная джоба без фикстур честно не реализована", async () => {
    const memory = createMemoryStore();
    const handler = createClusterByTopHandler(memory.store, {});
    const { ctx } = context({}, "browser");
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("окно depth и порог зажимаются в границы", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["a"]);
    const handler = createClusterByTopHandler(memory.store, { fixtures: fixturesFor({ a: TOP_A }) });
    const { ctx, job } = context({ depth: 10_000, threshold: 0 });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.depth).toBe(CLUSTER_BY_TOP_LIMITS.maxDepth);
    expect(report.threshold).toBe(CLUSTER_BY_TOP_LIMITS.minThreshold);
  });

  it("без частот лидер выбирается по алфавиту и это видно в notes", async () => {
    const memory = createMemoryStore();
    seedKeywords(memory.state, ["яблоко", "банан"]);
    const fixtures = fixturesFor({ яблоко: TOP_A, банан: TOP_B });
    const handler = createClusterByTopHandler(memory.store, { fixtures });
    const { ctx, job } = context();

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.leaderPhrase).toBe("банан");
    expect(report.clusters[0]?.frequency).toBeNull();
    expect(report.notes.join(" ")).toContain("частот Wordstat нет");
  });
});
