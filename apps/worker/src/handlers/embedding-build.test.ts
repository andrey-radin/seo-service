import { describe, expect, it } from "vitest";
import { createLocalEmbeddingProvider } from "@seo/llm";
import { createEmbeddingBuildHandler } from "./embedding-build";
import { createMemoryStore, createTestContext } from "./test-support";
import type { MemoryStoreState } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";

function seed(state: MemoryStoreState): void {
  state.projectDomains.set(PROJECT, "example.com");
  state.crawlGraph = {
    runId: RUN,
    pages: [{ url: "https://example.com/", title: "Главная" }],
    links: [],
  };
}

describe("embedding_build (F-T3-02)", () => {
  it("строит и идемпотентно перезаписывает векторы проекта", async () => {
    const { store, state } = createMemoryStore();
    seed(state);
    const provider = createLocalEmbeddingProvider();
    const handler = createEmbeddingBuildHandler(store, { providerFactory: () => provider });
    const { ctx } = createTestContext({
      kind: "embedding_build",
      lane: "service",
      payload: { projectId: PROJECT },
    });
    expect((await handler.handle(ctx))?.completeness).toBe(1);
    const first = state.embeddings.get(PROJECT)?.size ?? 0;
    expect(first).toBeGreaterThan(0);
    await handler.handle(ctx);
    expect(state.embeddings.get(PROJECT)?.size).toBe(first);
  });

  it("без данных честно возвращает полноту 0", async () => {
    const { store } = createMemoryStore();
    const handler = createEmbeddingBuildHandler(store, {
      providerFactory: () => createLocalEmbeddingProvider(),
    });
    const { ctx } = createTestContext({
      kind: "embedding_build",
      lane: "service",
      payload: { projectId: PROJECT },
    });
    expect((await handler.handle(ctx))?.completeness).toBe(0);
  });

  it("в browser-lane — честный отказ", async () => {
    const { store } = createMemoryStore();
    const handler = createEmbeddingBuildHandler(store);
    const { ctx } = createTestContext({
      kind: "embedding_build",
      lane: "browser",
      payload: { projectId: PROJECT },
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});
