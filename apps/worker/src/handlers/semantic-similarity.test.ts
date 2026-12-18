import { describe, expect, it } from "vitest";
import { createSemanticSimilarityHandler } from "./semantic-similarity";
import { createMemoryStore, createTestContext } from "./test-support";
import type { EmbeddingProvider } from "@seo/llm";

/** Тестовый провайдер: вектор зависит от темы текста — «котёл» и «дрель» ортогональны. */
function fakeProvider(): EmbeddingProvider {
  return {
    model: "fake-8d",
    dimensions: 8,
    async embed(texts: readonly string[]) {
      return texts.map((text) => {
        const v = new Array(8).fill(0);
        if (/котёл|котел/i.test(text)) v[0] = 1;
        else if (/дрель/i.test(text)) v[1] = 1;
        else v[2] = 1;
        return v;
      });
    },
  };
}

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

function boilerHtml(topic: string): string {
  const body = `Как выбрать ${topic} для дома. `.repeat(8);
  return `<!doctype html><html lang="ru"><head><title>${topic}</title>
    <meta name="description" content="Выбор ${topic}"></head>
    <body><h1>${topic}</h1><p>${body}</p></body></html>`;
}

const EVIDENCE: Record<string, string> = {
  a: boilerHtml("газовый котёл для отопления дома"),
  b: boilerHtml("газовый котёл для отопления дома"),
  c: boilerHtml("аккумуляторная дрель для ремонта"),
};

function reader(ref: string): Promise<string | null> {
  return Promise.resolve(EVIDENCE[ref] ?? null);
}

function meta(): Record<string, unknown> {
  return { contentType: "text/html", bytes: 900, ttfbMs: 120 };
}

describe("semantic_similarity handler", () => {
  it("находит кластер из двух похожих страниц и пишет semantic_near_duplicate", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "semantic_similarity",
      payload: { projectId: PROJECT_ID },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/boiler-a", evidenceRef: "a", meta: meta(), status: 200 });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/boiler-b", evidenceRef: "b", meta: meta(), status: 200 });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/drill", evidenceRef: "c", meta: meta(), status: 200 });

    await createSemanticSimilarityHandler(store, {
      providerFactory: () => fakeProvider(),
      readEvidenceHtml: reader,
    }).handle(ctx);

    const findings = state.findings.filter((f) => f.ruleId === "semantic_near_duplicate");
    expect(findings).toHaveLength(1);
    expect(findings[0]!.data).toMatchObject({ clusterSize: 2 });
    const members = (findings[0]!.data as { members: string[] }).members;
    expect(members).toEqual(["https://site.test/boiler-a", "https://site.test/boiler-b"]);
    const manifest = state.manifests.get(job.runId)?.semanticSimilarity as Record<string, unknown>;
    expect(manifest.status).toBe("ok");
    expect(manifest.clusters).toBe(1);
  });

  it("без crawl-страниц — no_data, без исключений", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "semantic_similarity",
      payload: { projectId: PROJECT_ID },
    });
    await createSemanticSimilarityHandler(store, {
      providerFactory: () => fakeProvider(),
      readEvidenceHtml: reader,
    }).handle(ctx);
    const manifest = state.manifests.get(job.runId)?.semanticSimilarity as Record<string, unknown>;
    expect(manifest.status).toBe("no_data");
  });
});
