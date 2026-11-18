import { describe, expect, it } from "vitest";
import { clusterByLemma, clusterByTop, intersectionSize } from "./index";

const TOP_A = ["https://a.ru/1", "https://b.ru/1", "https://c.ru/1", "https://d.ru/1"];
const TOP_B = ["https://a.ru/1", "https://b.ru/1", "https://c.ru/1", "https://e.ru/1"];
const TOP_C = ["https://x.ru/1", "https://y.ru/1", "https://z.ru/1", "https://w.ru/1"];

describe("clusterByTop (§17.1)", () => {
  it("unions phrases with TOP intersection ≥ threshold", () => {
    const result = clusterByTop([
      { keywordId: "k1", phrase: "купить котёл", top: TOP_A, frequency: 100 },
      { keywordId: "k2", phrase: "котёл купить", top: TOP_B, frequency: 500 },
      { keywordId: "k3", phrase: "котёл цена", top: TOP_C, frequency: 50 },
    ]);
    expect(result.status).toBe("complete");
    expect(result.clusters).toHaveLength(2);
    const leader = result.clusters[0]!;
    expect(leader.leaderKeywordId).toBe("k2");
    expect([...leader.keywordIds].sort()).toEqual(["k1", "k2"]);
  });

  it("does not merge when intersection is below threshold", () => {
    const result = clusterByTop(
      [
        { keywordId: "k1", phrase: "a", top: TOP_A },
        { keywordId: "k2", phrase: "b", top: TOP_B },
      ],
      { threshold: 4 },
    );
    expect(result.clusters).toHaveLength(2);
  });

  it("hard mode additionally requires the same TOP-1 URL", () => {
    const entries = [
      { keywordId: "k1", phrase: "a", top: ["https://same.ru/1", "https://b.ru/1", "https://c.ru/1"] },
      { keywordId: "k2", phrase: "b", top: ["https://other.ru/1", "https://same.ru/1", "https://b.ru/1", "https://c.ru/1"] },
    ];
    expect(clusterByTop(entries).clusters).toHaveLength(1);
    expect(clusterByTop(entries, { method: "hard" }).clusters).toHaveLength(2);
  });

  it("puts phrases without TOP into unclustered and reports partial", () => {
    const result = clusterByTop([
      { keywordId: "k1", phrase: "с топом", top: TOP_A },
      { keywordId: "k2", phrase: "без топа", top: [] },
    ]);
    expect(result.status).toBe("partial");
    expect(result.unclustered).toEqual(["без топа"]);
  });

  it("respects the depth limit", () => {
    const deepA = ["1", "2", "shared", "x"];
    const deepB = ["3", "4", "shared", "y"];
    const entries = [
      { keywordId: "a", phrase: "a", top: deepA },
      { keywordId: "b", phrase: "b", top: deepB },
    ];
    expect(clusterByTop(entries, { threshold: 1, depth: 4 }).clusters).toHaveLength(1);
    expect(clusterByTop(entries, { threshold: 1, depth: 2 }).clusters).toHaveLength(2);
  });

  it("rejects invalid threshold", () => {
    expect(() => clusterByTop([], { threshold: 0 })).toThrow();
  });
});

describe("intersectionSize", () => {
  it("counts common values", () => {
    expect(intersectionSize(new Set(["a", "b"]), new Set(["b", "c"]))).toBe(1);
  });
});

describe("clusterByLemma", () => {
  it("unions phrases whose lemma sets contain each other", () => {
    const result = clusterByLemma([
      { keywordId: "k1", phrase: "купить котёл", frequency: 100 },
      { keywordId: "k2", phrase: "купить котёл недорого", frequency: 300 },
      { keywordId: "k3", phrase: "монтаж котла", frequency: 50 },
    ]);
    const merged = result.clusters.find((cluster) => cluster.keywordIds.length === 2);
    expect(merged).toBeDefined();
    expect(merged!.leaderKeywordId).toBe("k2");
    expect(result.unclustered).toEqual([]);
  });

  it("mask mode requires exact mask equality", () => {
    const result = clusterByLemma(
      [
        { keywordId: "k1", phrase: "купить котёл" },
        { keywordId: "k2", phrase: "купить котёл недорого" },
      ],
      { method: "mask" },
    );
    expect(result.clusters).toHaveLength(2);
  });

  it("reports empty phrases as unclustered", () => {
    const result = clusterByLemma([{ keywordId: "k1", phrase: "" }]);
    expect(result.status).toBe("partial");
    expect(result.unclustered).toEqual([""]);
  });
});
