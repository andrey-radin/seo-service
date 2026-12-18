import { describe, expect, it } from "vitest";
import { lemmatizePhrase } from "@seo/shared";
import {
  buildLemmaGroupReport,
  createLemmaGroupHandler,
  preparePhrases,
} from "./lemma-group";
import { createMemoryStore, createTestContext } from "./test-support";

function mask(phrase: string): string {
  return lemmatizePhrase(phrase, { dropStopwords: true }).mask;
}

describe("preparePhrases", () => {
  it("дедуплицирует по нормализованному написанию и считает дубли", () => {
    const prepared = preparePhrases(
      ["Пластиковые окна", "пластиковые окна", "ПЛАСТИКОВЫЕ  ОКНА", "окна пластиковые"],
      [],
    );

    expect(prepared.unique).toHaveLength(2);
    expect(prepared.duplicates).toBe(2);
    expect(prepared.unique[0]?.phrase).toBe("Пластиковые окна");
    expect(prepared.unique[0]?.mask).toBe(mask("Пластиковые окна"));
  });

  it("отбрасывает фразы с минус-словами и отдаёт их списком", () => {
    const prepared = preparePhrases(
      ["пластиковые окна", "купить пластиковые окна", "окна под ключ"],
      ["купить"],
    );

    expect(prepared.unique.map((entry) => entry.phrase)).toEqual([
      "пластиковые окна",
      "окна под ключ",
    ]);
    expect(prepared.excluded).toEqual(["купить пластиковые окна"]);
  });

  it("минус-слово из нескольких лемм требует всех лемм во фразе", () => {
    const prepared = preparePhrases(
      ["купить окна", "купить пластиковые окна"],
      ["купить пластиковые"],
    );

    expect(prepared.unique.map((entry) => entry.phrase)).toEqual(["купить окна"]);
    expect(prepared.excluded).toEqual(["купить пластиковые окна"]);
  });

  it("пустые строки и строки из пробелов не попадают в результат", () => {
    const prepared = preparePhrases(["  ", "", "\t", "окна"], []);
    expect(prepared.unique.map((entry) => entry.phrase)).toEqual(["окна"]);
  });

  it("соблюдает лимит фраз", () => {
    const prepared = preparePhrases(["окна", "двери", "витражи"], [], { maxPhrases: 2 });
    expect(prepared.unique).toHaveLength(2);
  });
});

describe("buildLemmaGroupReport", () => {
  const phrases = ["пластиковые окна", "окна пластиковые", "купить пластиковые окна", "двери"];

  it("lemma: маски-подмножества сливаются в один кластер", () => {
    const prepared = preparePhrases(phrases, []);
    const report = buildLemmaGroupReport(
      { phrases, method: "lemma", minusWords: [], dropStopwords: true },
      prepared,
    );

    expect(report.method).toBe("lemma");
    expect(report.stats.uniquePhrases).toBe(4);
    expect(report.stats.clusterCount).toBe(2);

    const largest = report.clusters[0];
    expect(largest?.phrases).toHaveLength(3);
    expect(largest?.phrases).toEqual(
      expect.arrayContaining(["пластиковые окна", "окна пластиковые", "купить пластиковые окна"]),
    );
    expect(report.stats.clustered).toBe(4);
    expect(report.stats.unclustered).toBe(0);
    expect(report.stats.largestCluster).toBe(3);
  });

  it("mask: те же леммы в другом порядке — один кластер, лишняя лемма — другой", () => {
    const prepared = preparePhrases(phrases, []);
    const report = buildLemmaGroupReport(
      { phrases, method: "mask", minusWords: [], dropStopwords: true },
      prepared,
    );

    expect(report.method).toBe("mask");
    expect(report.stats.clusterCount).toBe(3);

    const sameMask = report.clusters.find((cluster) => cluster.phrases.length === 2);
    expect(sameMask?.phrases).toEqual(
      expect.arrayContaining(["пластиковые окна", "окна пластиковые"]),
    );
    expect(sameMask?.mask).toBe(mask("пластиковые окна"));
  });

  it("фразы из одних стоп-слов уходят в unclustered и объясняются в notes", () => {
    const list = ["и в на", "пластиковые окна"];
    const prepared = preparePhrases(list, []);
    const report = buildLemmaGroupReport(
      { phrases: list, method: "lemma", minusWords: [], dropStopwords: true },
      prepared,
    );

    expect(report.unclustered).toEqual(["и в на"]);
    expect(report.stats.unclustered).toBe(1);
    expect(report.stats.clustered).toBe(1);
    expect(report.notes.some((note) => note.includes("остались без лемм"))).toBe(true);
  });

  it("порог threshold для lemma/mask не применяется и это сказано в notes", () => {
    const prepared = preparePhrases(["окна"], []);
    const report = buildLemmaGroupReport(
      { phrases: ["окна"], method: "lemma", minusWords: [], dropStopwords: true },
      prepared,
    );
    expect(report.notes.some((note) => note.includes("порог threshold"))).toBe(true);
  });
});

describe("createLemmaGroupHandler", () => {
  const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

  it("пишет отчёт в manifest.lemmaGroup и сохраняет набор при projectId", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "lemma",
      payload: {
        projectId: PROJECT_ID,
        phrases: ["пластиковые окна", "окна пластиковые", "купить пластиковые окна"],
        method: "lemma",
        minusWords: [],
      },
    });

    const handler = createLemmaGroupHandler(store);
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.lemmaGroup as
      | {
          method: string;
          stats: { clusterCount: number; clustered: number };
          save: { requested: boolean; saved: boolean; setId: string | null; inserted: number };
        }
      | undefined;
    expect(report?.method).toBe("lemma");
    expect(report?.stats.clusterCount).toBe(1);
    expect(report?.stats.clustered).toBe(3);
    expect(report?.save.requested).toBe(true);
    expect(report?.save.saved).toBe(true);
    expect(report?.save.setId).not.toBeNull();
    expect(report?.save.inserted).toBe(3);

    expect(state.keywordSets).toHaveLength(1);
    expect(state.keywordSets[0]?.projectId).toBe(PROJECT_ID);
    expect(state.keywordSets[0]?.source).toBe("manual");
    expect(state.keywordSets[0]?.phrases).toHaveLength(3);
    expect(state.keywordSets[0]?.lemmaKeys.every((key) => typeof key === "string")).toBe(true);
  });

  it("без projectId набор не сохраняется, причина записана", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "lemma",
      payload: { phrases: ["окна", "двери"], method: "lemma", minusWords: [] },
    });

    const handler = createLemmaGroupHandler(store);
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.lemmaGroup as
      | { save: { requested: boolean; saved: boolean; reason: string | null } }
      | undefined;
    expect(report?.save.requested).toBe(true);
    expect(report?.save.saved).toBe(false);
    expect(report?.save.reason).toContain("нет projectId");
    expect(state.keywordSets).toEqual([]);
  });

  it("saveAsSet=false: набор не пишется даже при projectId", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "lemma",
      payload: {
        projectId: PROJECT_ID,
        phrases: ["окна"],
        method: "lemma",
        minusWords: [],
        saveAsSet: false,
      },
    });

    const handler = createLemmaGroupHandler(store);
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.lemmaGroup as
      | { save: { saved: boolean; reason: string | null } }
      | undefined;
    expect(report?.save.saved).toBe(false);
    expect(report?.save.reason).toContain("saveAsSet=false");
    expect(state.keywordSets).toEqual([]);
  });

  it("минус-слова не попадают ни в кластеры, ни в набор, но остаются в отчёте", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "lemma",
      payload: {
        projectId: PROJECT_ID,
        phrases: ["пластиковые окна", "купить пластиковые окна"],
        method: "lemma",
        minusWords: ["купить"],
      },
    });

    const handler = createLemmaGroupHandler(store);
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.lemmaGroup as
      | {
          excludedByMinus: string[];
          stats: { excluded: number; clustered: number };
          clusters: Array<{ phrases: string[] }>;
        }
      | undefined;
    expect(report?.excludedByMinus).toEqual(["купить пластиковые окна"]);
    expect(report?.stats.excluded).toBe(1);
    expect(report?.stats.clustered).toBe(1);
    expect(state.keywordSets[0]?.phrases).toEqual(["пластиковые окна"]);
  });

  it("mask-метод сохраняет в lemmaKey маску кластера", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "lemma",
      payload: {
        projectId: PROJECT_ID,
        phrases: ["пластиковые окна", "окна пластиковые", "купить пластиковые окна"],
        method: "mask",
        minusWords: [],
      },
    });

    const handler = createLemmaGroupHandler(store);
    await handler.handle(ctx);

    const expected = mask("пластиковые окна");
    expect(state.keywordSets[0]?.lemmaKeys.filter((key) => key === expected)).toHaveLength(2);
  });

  it("пустой phrases — validation, а не пустой набор", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "lemma", payload: { phrases: [] } });
    const handler = createLemmaGroupHandler(store);
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
    expect(state.keywordSets).toEqual([]);
  });

  it("фразы только из стоп-слов не сохраняются в набор", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "lemma",
      payload: { projectId: PROJECT_ID, phrases: ["и в на"], method: "lemma", minusWords: [] },
    });

    const handler = createLemmaGroupHandler(store);
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.lemmaGroup as
      | { save: { saved: boolean; inserted: number }; unclustered: string[] }
      | undefined;
    expect(report?.unclustered).toEqual(["и в на"]);
    expect(report?.save.inserted).toBe(0);
    expect(state.keywordSets[0]?.phrases).toEqual([]);
  });
});
