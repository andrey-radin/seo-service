import { describe, expect, it } from "vitest";
import {
  clusterBySimilarity,
  cosineSimilarity,
  pairsAboveThreshold,
} from "./semantic-similarity";

describe("cosineSimilarity", () => {
  it("одинаковые векторы → 1, ортогональные → 0, нулевой вектор → 0", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe("pairsAboveThreshold", () => {
  it("собирает пары выше порога без self-match и дублей", () => {
    const neighbors = [
      { id: "a", neighbors: [{ id: "a", similarity: 1 }, { id: "b", similarity: 0.9 }, { id: "c", similarity: 0.5 }] },
      { id: "b", neighbors: [{ id: "a", similarity: 0.9 }, { id: "c", similarity: 0.4 }] },
    ];
    const pairs = pairsAboveThreshold(neighbors, 0.85);
    expect(pairs).toEqual([{ a: "a", b: "b", similarity: 0.9 }]);
  });
});

describe("clusterBySimilarity", () => {
  it("union-find собирает транзитивные кластеры, одиночки отбрасываются", () => {
    const pairs = [
      { a: "a", b: "b", similarity: 0.9 },
      { a: "b", b: "c", similarity: 0.88 },
      { a: "x", b: "y", similarity: 0.7 },
    ];
    const clusters = clusterBySimilarity(pairs);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.members).toEqual(["a", "b", "c"]);
    expect(clusters[0]!.maxSimilarity).toBe(0.9);
    expect(clusters[1]!.members).toEqual(["x", "y"]);
  });
});
