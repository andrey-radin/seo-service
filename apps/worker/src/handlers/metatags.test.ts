import { existsSync, statSync } from "node:fs";
import { LlmError, type LlmProvider, type StructuredInput } from "@seo/llm";
import { describe, expect, it } from "vitest";
import { createMetatagsHandler, type MetatagsCachePort } from "./metatags";
import { createMemoryStore, createTestContext } from "./test-support";

/** PH-01 волна 2: `seo-metatags` — успех, кэш, деградация, честный пропуск страницы. */

const PROJECT = "11111111-1111-4111-8111-111111111111";

const OUTPUT = {
  rows: [
    {
      url: "https://site.test/",
      newTitle: "Продвижение сайта в Москве | SEO-center",
      newDescription: "Продвижение сайта в Москве: аудит, семантика, техника. Закажите расчёт у «SEO-center».",
      keysUsed: ["продвижение сайта"],
      notes: [],
    },
  ],
  notes: [],
};

function fakeProvider(value: unknown, calls?: { count: number }): LlmProvider {
  return {
    name: "test",
    listModels: async () => [],
    complete: async () => {
      throw new Error("unused");
    },
    completeStructured: async <T>(input: StructuredInput<T>) => {
      if (calls) calls.count += 1;
      return {
        value: input.schema.parse(value),
        completion: {
          text: JSON.stringify(value),
          model: "test-model",
          usage: { promptTokens: 100, completionTokens: 200, totalTokens: 300 },
          costUsd: 0.001,
          finishReason: "stop",
        },
        retries: 0,
      };
    },
  };
}

const failingProvider: LlmProvider = {
  name: "test",
  listModels: async () => [],
  complete: async () => {
    throw new Error("unused");
  },
  completeStructured: async () => {
    throw new LlmError("provider_unavailable", "provider down");
  },
};

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: PROJECT,
    brand: "SEO-center",
    region: "213",
    pages: [
      {
        url: "https://site.test/",
        title: "Старый title",
        description: "Старое описание",
        queries: ["продвижение сайта"],
      },
    ],
    ...overrides,
  };
}

function reportOf(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): Record<string, unknown> {
  return (state.manifests.get(runId)?.metatags ?? {}) as Record<string, unknown>;
}

describe("createMetatagsHandler", () => {
  it("составляет метатеги и пишет CSV", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "meta_tag_edit", payload: payload() });
    const handler = createMetatagsHandler(store, {
      providerFactory: () => fakeProvider(OUTPUT),
      now: () => new Date("2026-11-22T00:00:00.000Z"),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect(report.cached).toBe(false);
    const rows = report.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.newTitle).toBe(OUTPUT.rows[0]!.newTitle);
    expect(rows[0]!.newDescription).toBe(OUTPUT.rows[0]!.newDescription);
    expect(rows[0]!.changed).toBe(true);
    expect(rows[0]!.oldTitle).toBe("Старый title");

    // CSV регистрируется как report-артефакт и реально существует.
    const record = state.reports.find((entry) => entry.template === "meta_tag_edit");
    expect(record?.format).toBe("csv");
    expect(record?.path).toBeTruthy();
    expect(existsSync(record!.path!)).toBe(true);
    expect(statSync(record!.path!).size).toBeGreaterThan(0);
  });

  it("страница без ответа рубрики остаётся честным пропуском, а не выдумкой", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "meta_tag_edit",
      payload: payload({
        pages: [
          { url: "https://site.test/", queries: ["продвижение сайта"] },
          { url: "https://site.test/about", queries: ["о компании"] },
        ],
      }),
    });
    const handler = createMetatagsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });

    await handler.handle(ctx);
    const rows = reportOf(state, job.runId).rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    const about = rows.find((row) => row.url === "https://site.test/about");
    expect(about?.newTitle).toBeNull();
    expect(String((about?.notes as string[])[0])).toMatch(/не вернула/);
  });

  it("берёт готовый ответ из кэша и не вызывает LLM", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "meta_tag_edit", payload: payload() });
    const calls = { count: 0 };
    const cache: MetatagsCachePort = {
      get: async () => ({ output: OUTPUT, cost: 0.002 }),
      put: async () => undefined,
    };
    const handler = createMetatagsHandler(store, {
      providerFactory: () => fakeProvider(OUTPUT, calls),
      cache,
    });

    await handler.handle(ctx);
    expect(calls.count).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect(report.cached).toBe(true);
    expect(report.costUsd).toBe(0.002);
  });

  it("читает частотность из кэша Wordstat (не выдумывает число)", async () => {
    const { store, state } = createMemoryStore();
    state.wordstatFrequencies = [
      {
        phrase: "продвижение сайта",
        region: "213",
        freqType: "exact",
        shows: 12_000,
        collectedAt: new Date("2026-11-01"),
      },
    ];
    const { ctx, job } = createTestContext({
      kind: "meta_tag_edit",
      payload: payload({ useWordstat: true }),
    });
    const handler = createMetatagsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });

    await handler.handle(ctx);
    const wordstat = reportOf(state, job.runId).wordstat as {
      requested: boolean;
      rows: Array<{ phrase: string; shows: number }>;
    };
    expect(wordstat.requested).toBe(true);
    expect(wordstat.rows[0]).toMatchObject({ phrase: "продвижение сайта", shows: 12_000 });
  });

  it("без провайдера честно пишет unavailable и не создаёт CSV", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "meta_tag_edit", payload: payload() });
    const handler = createMetatagsHandler(store);

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("unavailable");
    expect(String(report.reason)).toMatch(/провайдер не настроен/);
    expect(state.reports).toHaveLength(0);
  });

  it("ошибка LLM деградирует в unavailable, а не роняет шаг", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "meta_tag_edit", payload: payload() });
    const handler = createMetatagsHandler(store, { providerFactory: () => failingProvider });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    expect(String(reportOf(state, job.runId).reason)).toMatch(/provider_unavailable/);
  });

  it("browser lane — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "meta_tag_edit",
      lane: "browser",
      payload: payload(),
    });
    const handler = createMetatagsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("невалидный payload — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "meta_tag_edit", payload: { brand: "SEO-center" } });
    const handler = createMetatagsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
