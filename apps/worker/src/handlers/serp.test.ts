import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { JobError } from "@seo/shared";
import type { SerpFixtureMap } from "@seo/serp";
import { createMemoryStore, createTestContext } from "./test-support";
import { createSerpHandler, type SerpUnitReport } from "./serp";

/** F-T2-01/F-T2-02: SERP-сбор на фикстурах, без сети. */

function serpItems(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): SerpUnitReport[] {
  return (state.manifestItems.get(runId)?.get("serp") ?? []) as SerpUnitReport[];
}

function detailOf(fn: () => Promise<unknown>): Promise<string> {
  return fn().then(
    () => {
      throw new Error("ожидалась ошибка, но её нет");
    },
    (error: { detail?: string }) => error.detail ?? "",
  );
}

const fixtures: SerpFixtureMap = {
  "yandex|213|desktop|seo аудит": {
    organic: [
      { url: "https://other.test/1", title: "Чужой" },
      { url: "https://www.example.com/page", title: "Наш", snippet: "Сниппет" },
      { url: "https://example.com/second", title: "Наш второй" },
    ],
    features: { ads: 3, maps: true },
  },
  "yandex|213|desktop|нет нас": {
    organic: [{ url: "https://other.test/only", title: "Чужой" }],
    features: { ads: 0 },
  },
  "yandex|213|desktop|пусто": {
    organic: [],
  },
};

function positionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    query: "seo аудит",
    domain: "example.com",
    region: "213",
    device: "desktop",
    engine: "yandex",
    depth: 10,
    projectId: randomUUID(),
    ...overrides,
  };
}

describe("serp_position_check", () => {
  it("находит наш URL, считает позицию 1-based и каннибализацию", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const items = serpItems(state, job.runId);
    expect(items).toHaveLength(1);
    const report = items[0];
    if (!report) throw new Error("unreachable");

    expect(report.status).toBe("found");
    // Реклама (features.ads=3) не сдвигает organic-позицию.
    expect(report.organicPosition).toBe(2);
    expect(report.rankingUrl).toBe("https://www.example.com/page");
    expect(report.ourUrls).toHaveLength(2);
    expect(report.cannibalization).toBe(true);
    expect(report.features.ads).toBe(3);
    expect(report.features.maps).toBe(true);
    expect(report.organic.map((row) => row.position)).toEqual([1, 2, 3]);
    expect(report.depthChecked).toBe(3);
    expect(report.cached).toBe(false);
    expect(report.provider.startsWith("fixture:")).toBe(true);

    // Точечная проверка пишет позиции в БД (в памяти).
    expect(state.serpPositions).toHaveLength(1);
    expect(state.serpPositions[0]).toMatchObject({
      phrase: "seo аудит",
      organicPosition: 2,
      status: "found",
      engine: "yandex",
      device: "desktop",
      region: "213",
    });
  });

  it("not_found даёт position=null, а не 0/100", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload({ query: "нет нас" }),
    });

    await handler.handle(ctx);
    const report = serpItems(state, job.runId)[0];
    if (!report) throw new Error("unreachable");
    expect(report.status).toBe("not_found");
    expect(report.organicPosition).toBeNull();
    expect(report.ourUrls).toEqual([]);
    expect(report.cannibalization).toBe(false);

    expect(state.serpPositions[0]).toMatchObject({ status: "not_found", organicPosition: null });
  });

  it("кэш TTL 24ч: повторный запрос не пишет новую строку и помечает cached", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });

    const first = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });
    await handler.handle(first.ctx);

    const second = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });
    await handler.handle(second.ctx);

    expect(state.serpCache).toHaveLength(1);
    const cachedReport = serpItems(state, second.job.runId)[0];
    expect(cachedReport?.cached).toBe(true);
    expect(cachedReport?.organicPosition).toBe(2);
  });

  it("workspace-кэш: запрос, собранный другим проектом workspace, переиспользуется (патч v3.8.1 §6)", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });

    const firstProject = randomUUID();
    await handler.handle(
      createTestContext({
        kind: "serp_position_check",
        method: "cloud",
        payload: positionPayload({ projectId: firstProject }),
      }).ctx,
    );
    expect(state.serpCache).toHaveLength(1);

    // Второй проект того же workspace: тот же запрос — должен взять
    // workspace-кэш, а не ходить в провайдер.
    const secondProject = randomUUID();
    const second = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload({ projectId: secondProject }),
    });
    await handler.handle(second.ctx);

    // Новая строка кэша не пишется: результат переиспользован.
    expect(state.serpCache).toHaveLength(1);
    const report = serpItems(state, second.job.runId)[0];
    expect(report?.cached).toBe(true);
    expect(report?.cacheSource).toBe("internal_cache");
    expect(report?.organicPosition).toBe(2);
  });

  it("истёкший кэш не используется", async () => {
    const { store, state } = createMemoryStore();
    // Фикстурный провайдер штампует fetchedAt реальным временем, поэтому
    // «будущее» считаем от текущего момента, а не от фиксированной даты:
    // иначе тест зависит от календаря.
    const firstNow = new Date();
    let now = firstNow;
    const handler = createSerpHandler(store, { fixtures, now: () => now });

    const first = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });
    await handler.handle(first.ctx);
    expect(state.serpCache).toHaveLength(1);

    now = new Date(firstNow.getTime() + 3 * 24 * 60 * 60 * 1_000);
    const second = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });
    await handler.handle(second.ctx);
    // Патч v3.8.1 §6: project-кэш истёк (TTL 24ч), но workspace-кэш жив
    // (TTL 7 дней) — результат переиспользуется (internal_cache), новая
    // строка кэша не пишется.
    expect(state.serpCache).toHaveLength(1);
    const report = serpItems(state, second.job.runId)[0];
    expect(report?.cached).toBe(true);
    expect(report?.cacheSource).toBe("internal_cache");
  });

  it("пустая выдача — not_found с depthChecked=0", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload({ query: "пусто" }),
    });
    await handler.handle(ctx);
    const report = serpItems(state, job.runId)[0];
    expect(report?.status).toBe("not_found");
    expect(report?.depthChecked).toBe(0);
  });
});

describe("честные отказы", () => {
  it("cloud без ключа — source_unavailable, но unit-отчёт сохранён", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store);
    const { ctx, job } = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: positionPayload(),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
    const report = serpItems(state, job.runId)[0];
    expect(report?.status).toBe("unavailable");
    expect(report?.error).toContain("source_unavailable");
    // Никаких выдуманных позиций.
    expect(state.serpPositions).toHaveLength(0);
  });

  it("browser-lane без Playwright — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store);
    const { ctx } = createTestContext({
      kind: "serp_position_check",
      lane: "browser",
      method: "browser",
      payload: positionPayload(),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("browser-провайдер в service-lane тоже отказывает честно", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store);
    const { ctx } = createTestContext({
      kind: "serp_collect",
      method: null,
      payload: positionPayload({ domain: undefined }),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});

describe("serp_collect (ТОП-URL)", () => {
  it("не требует домена, отдаёт organic и не пишет positions", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: {
        query: "seo аудит",
        region: "213",
        device: "desktop",
        engine: "yandex",
        depth: 10,
        projectId: randomUUID(),
      },
    });

    await handler.handle(ctx);
    const report = serpItems(state, job.runId)[0];
    if (!report) throw new Error("unreachable");
    expect(report.status).toBe("found");
    expect(report.organicPosition).toBeNull();
    expect(report.organic).toHaveLength(3);
    expect(report.organic[1]?.snippet).toBe("Сниппет");
    expect(state.serpPositions).toHaveLength(0);
    expect(state.serpCache).toHaveLength(1);
  });

  it("поддерживает payload.queries (несколько фраз в одной unit-джобе)", async () => {
    const { store, state } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: {
        queries: ["seo аудит", "нет нас"],
        region: "213",
        device: "desktop",
        engine: "yandex",
        depth: 10,
      },
    });
    await handler.handle(ctx);
    expect(serpItems(state, job.runId)).toHaveLength(2);
  });
});

describe("mode=tracked_keywords", () => {
  it("берёт фразы проекта и домен проекта", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    await store.saveKeywordSet({
      projectId,
      name: "база",
      keywords: [{ phrase: "seo аудит" }, { phrase: "нет нас" }],
    });
    state.projectDomains.set(projectId, "example.com");

    const handler = createSerpHandler(store, { fixtures });
    const { ctx, job } = createTestContext({
      kind: "serp_position_check",
      method: "cloud",
      payload: {
        mode: "tracked_keywords",
        projectId,
        region: "213",
        device: "desktop",
        engine: "yandex",
        depth: 10,
      },
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const reports = serpItems(state, job.runId);
    expect(reports).toHaveLength(2);
    expect(reports.map((report) => report.query)).toEqual(["seo аудит", "нет нас"]);
    expect(reports.map((report) => report.status)).toEqual(["found", "not_found"]);
    expect(state.serpPositions).toHaveLength(2);
  });
});

describe("валидация", () => {
  it("без region — ошибка", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "serp_position_check",
      payload: positionPayload({ region: undefined }),
    });
    expect(await detailOf(() => handler.handle(ctx))).toContain("region");
  });

  it("без query — ошибка", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "serp_collect",
      payload: { region: "213", device: "desktop", engine: "yandex" },
    });
    expect(await detailOf(() => handler.handle(ctx))).toContain("query");
  });

  it("serp_position_check без домена и projectId — ошибка", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store, { fixtures });
    const { ctx } = createTestContext({
      kind: "serp_position_check",
      payload: positionPayload({ domain: undefined, projectId: undefined }),
    });
    expect(await detailOf(() => handler.handle(ctx))).toContain("domain");
  });
});

describe("JobError detail", () => {
  it("недоступность провайдера не маскируется под валидацию", async () => {
    const { store } = createMemoryStore();
    const handler = createSerpHandler(store);
    const { ctx } = createTestContext({
      kind: "serp_collect",
      method: "cloud",
      payload: { query: "x", region: "213", device: "desktop", engine: "yandex" },
    });
    const error = await handler.handle(ctx).catch((value: JobError) => value);
    expect(error).toMatchObject({ code: "source_unavailable" });
  });
});
