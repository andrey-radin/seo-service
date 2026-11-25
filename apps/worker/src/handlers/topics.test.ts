import { existsSync } from "node:fs";
import { LlmError, type LlmProvider, type StructuredInput } from "@seo/llm";
import { describe, expect, it } from "vitest";
import { createTopicsHandler, type TopicsCachePort } from "./topics";
import { createMemoryStore, createTestContext } from "./test-support";

/** PH-01 волна 2: `seo-topics` — успех, кэш, деградация, честная частота и count. */

const PROJECT = "11111111-1111-4111-8111-111111111111";

const OUTPUT = {
  topics: [
    {
      title: "Как выбрать SEO-подрядчика",
      intent: "commercial",
      h2: ["Критерии выбора", "Вопросы подрядчику"],
      keywords: ["продвижение сайта", "SEO Москва"],
      whyUnique: "Нет в списке исключённых тем.",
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
    topic: "продвижение сайта",
    region: "213",
    count: 1,
    semanticCore: ["продвижение сайта", "SEO Москва"],
    ...overrides,
  };
}

function reportOf(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): Record<string, unknown> {
  return (state.manifests.get(runId)?.topics ?? {}) as Record<string, unknown>;
}

describe("createTopicsHandler", () => {
  it("генерирует темы и пишет CSV", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "topics_generate", payload: payload() });
    const handler = createTopicsHandler(store, {
      providerFactory: () => fakeProvider(OUTPUT),
      now: () => new Date("2026-11-22T00:00:00.000Z"),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect(report.cached).toBe(false);
    const topics = report.topics as Array<Record<string, unknown>>;
    expect(topics).toHaveLength(1);
    expect(topics[0]!.title).toBe(OUTPUT.topics[0]!.title);
    expect(topics[0]!.h2).toEqual(OUTPUT.topics[0]!.h2);

    const record = state.reports.find((entry) => entry.template === "topics_generate");
    expect(record?.format).toBe("csv");
    expect(record?.path).toBeTruthy();
    expect(existsSync(record!.path!)).toBe(true);
  });

  it("подставляет частоту только там, где она есть; остальное — честный null", async () => {
    const { store, state } = createMemoryStore();
    state.wordstatFrequencies = [
      {
        phrase: "продвижение сайта",
        region: "213",
        freqType: "exact",
        shows: 1_200,
        collectedAt: new Date("2026-11-01"),
      },
    ];
    const { ctx, job } = createTestContext({
      kind: "topics_generate",
      payload: payload({ useWordstat: true }),
    });
    const handler = createTopicsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });

    await handler.handle(ctx);
    const topics = reportOf(state, job.runId).topics as Array<{
      keywords: Array<{ phrase: string; shows: number | null }>;
    }>;
    expect(topics[0]!.keywords).toEqual([
      { phrase: "продвижение сайта", shows: 1_200 },
      { phrase: "SEO Москва", shows: null },
    ]);
  });

  it("честно сообщает, если тем пришло не столько, сколько просили", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "topics_generate",
      payload: payload({ count: 5 }),
    });
    const handler = createTopicsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });

    await handler.handle(ctx);
    const notes = reportOf(state, job.runId).notes as string[];
    expect(notes.join(" ")).toMatch(/Запрошено 5 тем, рубрика вернула 1/);
  });

  it("берёт готовый ответ из кэша и не вызывает LLM", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "topics_generate", payload: payload() });
    const calls = { count: 0 };
    const cache: TopicsCachePort = {
      get: async () => ({ output: OUTPUT, cost: 0.002 }),
      put: async () => undefined,
    };
    const handler = createTopicsHandler(store, {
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

  it("без провайдера честно пишет unavailable", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "topics_generate", payload: payload() });
    const handler = createTopicsHandler(store);

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("unavailable");
    expect(String(report.reason)).toMatch(/провайдер не настроен/);
    expect(state.reports).toHaveLength(0);
  });

  it("ошибка LLM деградирует в unavailable", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "topics_generate", payload: payload() });
    const handler = createTopicsHandler(store, { providerFactory: () => failingProvider });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    expect(String(reportOf(state, job.runId).reason)).toMatch(/provider_unavailable/);
  });

  it("browser lane — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "topics_generate",
      lane: "browser",
      payload: payload(),
    });
    const handler = createTopicsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("невалидный payload — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "topics_generate",
      payload: { brand: "SEO-center" },
    });
    const handler = createTopicsHandler(store, { providerFactory: () => fakeProvider(OUTPUT) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
