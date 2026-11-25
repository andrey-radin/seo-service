import { describe, expect, it } from "vitest";
import {
  LOCAL_EMBEDDING_DIMENSIONS,
  cosineSimilarity,
  createEmbeddingProvider,
  createLocalEmbeddingProvider,
  localEmbed,
} from "./embeddings";

describe("embeddings (F-T3-02)", () => {
  it("локальный провайдер детерминирован и нормирован", async () => {
    const a = localEmbed("купить пластиковые окна");
    const b = localEmbed("купить пластиковые окна");
    expect(a).toHaveLength(LOCAL_EMBEDDING_DIMENSIONS);
    expect(a).toEqual(b);
    const norm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 6);
  });

  it("близость одного текста — 1, разных — меньше 1", async () => {
    const provider = createLocalEmbeddingProvider();
    const [first, second] = await provider.embed(["окна пластиковые", "автомобильные шины"]);
    expect(cosineSimilarity(first ?? [], first ?? [])).toBeCloseTo(1, 5);
    expect(cosineSimilarity(first ?? [], second ?? [])).toBeLessThan(0.6);
  });

  it("вырожденные векторы дают 0, а не 1", () => {
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
  });

  it("без ключа выбирается локальный провайдер", () => {
    const provider = createEmbeddingProvider({
      EMBEDDING_PROVIDER: "local",
      EMBEDDING_DIMENSIONS: 256,
    } as never);
    expect(provider.model).toBe("local-hashing-v1");
    expect(provider.dimensions).toBe(LOCAL_EMBEDDING_DIMENSIONS);
  });
});
