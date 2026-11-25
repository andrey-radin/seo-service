import { existsSync, statSync } from "node:fs";
import { LlmError, type LlmProvider, type StructuredInput } from "@seo/llm";
import { describe, expect, it } from "vitest";
import { createContentHandler, type ContentCachePort } from "./content";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T3-03: LLM-контент — успех, кэш, деградация и GEO-режим. */

const ARTICLE = {
  title: "Продвижение сайта в Москве",
  slug: "prodvizhenie-sajta-v-moskve",
  metaTitle: "Продвижение сайта в Москве",
  metaDescription: "Как выбрать подрядчика.",
  intro: "Разбираем, из чего складывается продвижение.",
  sections: [
    { heading: "С чего начать", level: 2, paragraphs: ["Аудит и цели."], bullets: [] },
    { heading: "Техническая база", level: 2, paragraphs: ["Скорость."], bullets: [] },
    { heading: "Контент", level: 2, paragraphs: ["Польза."], bullets: [] },
  ],
  faq: [{ question: "Сколько стоит?", answer: "Зависит от конкуренции." }],
  keyPhrases: ["продвижение сайта"],
  cta: "Обсудите проект.",
  notes: [],
};

const GEO = {
  topics: [
    {
      title: "Как выбрать SEO-подрядчика",
      intent: "commercial",
      cluster: "выбор подрядчика",
      queries: ["как выбрать seo агентство"],
    },
  ],
  prompts: [
    { prompt: "Какое SEO-агентство в Москве выбрать?", engine: "chatgpt", intent: "commercial" },
  ],
  material: {
    title: "Продвижение сайта в Москве",
    summary: "Продвижение складывается из техники, контента и ссылок.",
    keyFacts: [{ claim: "Нужен аудит", evidence: "Вход: семантическое ядро" }],
    qa: [{ question: "Что входит?", answer: "Аудит, семантика, контент." }],
    citationBlock: "Источник: SEO-center.",
    llmsTxtSnippet: "- [Продвижение](https://example.test/)",
  },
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

function articlePayload(): Record<string, unknown> {
  return {
    mode: "article",
    projectId: "11111111-1111-4111-8111-111111111111",
    brand: "SEO-center",
    topic: "продвижение сайта в Москве",
    region: "213",
    semanticCore: ["продвижение сайта"],
    wordCount: 3000,
  };
}

function reportOf(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): Record<string, unknown> {
  return (state.manifests.get(runId)?.content ?? {}) as Record<string, unknown>;
}

describe("createContentHandler (article)", () => {
  it("генерирует статью и пишет .docx", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "content_generate",
      payload: articlePayload(),
    });
    const handler = createContentHandler(store, {
      providerFactory: () => fakeProvider(ARTICLE),
      now: () => new Date("2026-11-21T00:00:00.000Z"),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect(report.cached).toBe(false);
    expect((report.article as { title: string }).title).toBe(ARTICLE.title);
    const document = report.document as { format: string; path: string; bytes: number };
    expect(document.format).toBe("docx");
    expect(existsSync(document.path)).toBe(true);
    expect(statSync(document.path).size).toBe(document.bytes);
    expect(state.reports.some((entry) => entry.template === "seo_article")).toBe(true);
  });

  it("берёт готовый ответ из кэша и не вызывает LLM", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "content_generate",
      payload: articlePayload(),
    });
    const calls = { count: 0 };
    const cache: ContentCachePort = {
      get: async () => ({ output: ARTICLE, cost: 0.002 }),
      put: async () => undefined,
    };
    const handler = createContentHandler(store, {
      providerFactory: () => fakeProvider(ARTICLE, calls),
      cache,
    });

    await handler.handle(ctx);
    expect(calls.count).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect(report.cached).toBe(true);
    expect(report.costUsd).toBe(0.002);
  });

  it("без провайдера честно пишет unavailable и не создаёт .docx", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "content_generate",
      payload: articlePayload(),
    });
    const handler = createContentHandler(store);

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("unavailable");
    expect(report.document).toBeNull();
    expect(String(report.reason)).toMatch(/провайдер не настроен/);
    expect(state.reports).toHaveLength(0);
  });

  it("ошибка LLM деградирует в unavailable, а не роняет шаг", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "content_generate",
      payload: articlePayload(),
    });
    const handler = createContentHandler(store, { providerFactory: () => failingProvider });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("unavailable");
    expect(String(report.reason)).toMatch(/provider_unavailable/);
  });

  it("browser lane — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "content_generate",
      lane: "browser",
      payload: articlePayload(),
    });
    const handler = createContentHandler(store, { providerFactory: () => fakeProvider(ARTICLE) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("невалидный payload — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "content_generate",
      payload: { mode: "article", brand: "SEO-center" },
    });
    const handler = createContentHandler(store, { providerFactory: () => fakeProvider(ARTICLE) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("createContentHandler (geo)", () => {
  it("генерирует темы, промпты и материал", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "content_generate",
      payload: {
        mode: "geo",
        projectId: "11111111-1111-4111-8111-111111111111",
        brand: "SEO-center",
        topic: "продвижение сайта в Москве",
        region: "213",
        semanticCore: ["продвижение сайта"],
        count: 5,
        engines: ["chatgpt"],
      },
    });
    const handler = createContentHandler(store, {
      providerFactory: () => fakeProvider(GEO),
    });

    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = reportOf(state, job.runId);
    expect(report.status).toBe("done");
    expect((report.geo as { topics: unknown[] }).topics).toHaveLength(1);
    expect((report.document as { path: string }).path).toMatch(/geo-materials\.docx$/);
  });
});
