import { describe, expect, it } from "vitest";
import type { KeywordRow, WordstatFrequencyRow } from "@seo/db";
import {
  buildPromptResearch,
  buildPromptResearchCsv,
  classifyPromptIntent,
  frequencyByPhrase,
  topicOf,
} from "./prompt-research";

const NOW = new Date("2026-12-18T10:00:00Z");

function phrase(value: string): KeywordRow {
  return { phrase: value } as KeywordRow;
}

function freq(value: string, shows: number, freqType = "base"): WordstatFrequencyRow {
  return { phrase: value, region: "213", freqType, shows, collectedAt: NOW };
}

describe("classifyPromptIntent / topicOf", () => {
  it("распознаёт интент по маркерам и бренду", () => {
    expect(classifyPromptIntent("купить пластиковые окна")).toBe("commercial");
    expect(classifyPromptIntent("как выбрать пластиковые окна")).toBe("informational");
    expect(classifyPromptIntent("пластиковые окна или деревянные")).toBe("comparison");
    expect(classifyPromptIntent("Acme пластиковые окна", "Acme")).toBe("branded");
    expect(classifyPromptIntent("пластиковые окна")).toBe("neutral");
  });

  it("снимает ведущие и хвостовые «покупочные» слова, но не опустошает фразу", () => {
    expect(topicOf("купить пластиковые окна")).toBe("пластиковые окна");
    expect(topicOf("пластиковые окна цены")).toBe("пластиковые окна");
    expect(topicOf("купить")).toBe("купить");
    expect(topicOf("окна")).toBe("окна");
  });
});

describe("frequencyByPhrase", () => {
  it("берёт максимальную частотность по фразе без учёта типа", () => {
    const map = frequencyByPhrase([
      freq("окна", 5_000),
      freq("окна", 120, "exact"),
      freq("Окна", 7_000, "phrase"),
    ]);
    expect(map.get("окна")).toBe(7_000);
    expect(map.size).toBe(1);
  });
});

describe("buildPromptResearch", () => {
  it("кластеризует по леммам, весит частотой и генерирует промпты по интенту", () => {
    const report = buildPromptResearch(
      "p1",
      [phrase("купить пластиковые окна"), phrase("пластиковые окна купить")],
      [freq("купить пластиковые окна", 1_200)],
      { keywordSetId: "set-1", region: "213", now: () => NOW },
    );
    expect(report.totals).toMatchObject({ phrases: 2, clusters: 1, prompts: 3, withFrequency: 1 });
    const cluster = report.clusters[0]!;
    expect(cluster.frequency).toBe(1_200);
    expect(cluster.phrases).toBe(2);
    // Дубли по тексту промпта внутри кластера не размножаются.
    expect(new Set(cluster.prompts.map((prompt) => prompt.text)).size).toBe(cluster.prompts.length);
    expect(cluster.prompts.map((prompt) => prompt.intent)).toEqual([
      "commercial",
      "commercial",
      "commercial",
    ]);
  });

  it("сортирует кластеры по частоте и ограничивает промпты на кластер", () => {
    const report = buildPromptResearch(
      "p1",
      [phrase("первое"), phrase("второе")],
      [freq("первое", 10), freq("второе", 500)],
      { keywordSetId: "set-1", region: "213", promptsPerCluster: 2, now: () => NOW },
    );
    expect(report.clusters.map((cluster) => cluster.leaderPhrase)).toEqual(["второе", "первое"]);
    expect(report.clusters.every((cluster) => cluster.prompts.length <= 2)).toBe(true);
    expect(report.totals.prompts).toBe(4);
  });

  it("пустой набор даёт честный ноль с заметками", () => {
    const report = buildPromptResearch("p1", [], [], {
      keywordSetId: "set-1",
      region: "213",
      now: () => NOW,
    });
    expect(report.totals).toEqual({ phrases: 0, clusters: 0, prompts: 0, withFrequency: 0 });
    expect(report.notes.join(" ")).toContain("набор фраз пуст");
    expect(report.notes.join(" ")).toContain("частот Wordstat в кэше нет");
  });

  it("CSV: заголовок и экранирование", () => {
    const report = buildPromptResearch(
      "p1",
      [phrase("Acme, Inc окна")],
      [],
      { keywordSetId: "set-1", region: "213", brand: "Acme, Inc", now: () => NOW },
    );
    const csv = buildPromptResearchCsv(report);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("cluster,leader,frequency,intent,template,prompt,base_phrase");
    expect(lines.length).toBeGreaterThan(1);
    expect(csv).toContain('"Acme, Inc окна"');
  });
});
