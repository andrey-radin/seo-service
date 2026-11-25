import { describe, expect, it } from "vitest";
import { retrieve } from "./retrieve";
import type { RetrievalDoc } from "./types";

const docs: RetrievalDoc[] = [
  { ref: "finding:title_missing", kind: "finding", title: "Title отсутствует", text: "На странице нет заголовка" },
  { ref: "position:окна", kind: "position", title: "Окна", text: "Позиция по запросу окна пластиковые" },
];

describe("гибридный retrieval (F-T3-02)", () => {
  it("без векторов работает чистый BM25", () => {
    const hits = retrieve(docs, "окна", { topK: 2 });
    expect(hits[0]?.ref).toBe("position:окна");
  });

  it("векторная близость поднимает релевантный фрагмент", () => {
    const hits = retrieve(docs, "окна", {
      topK: 2,
      vectorScores: new Map([
        ["finding:title_missing", 0.95],
        ["position:окна", 0.1],
      ]),
      vectorWeight: 2,
    });
    expect(hits[0]?.ref).toBe("finding:title_missing");
  });

  it("вектор с низкой близостью не добавляет шумовые фрагменты", () => {
    const hits = retrieve(docs, "окна", {
      topK: 2,
      vectorScores: new Map([["finding:title_missing", 0.1]]),
    });
    expect(hits.map((hit) => hit.ref)).toEqual(["position:окна"]);
  });
});
