import { describe, expect, it } from "vitest";
import type { RuleFinding } from "../helpers/rule-finding";
import type { TextMetrics } from "../text/metrics";
import {
  OPTIMIZATION_RULE_PENALTY,
  scoreOptimization,
  type OptimizationInput,
  type OptimizationMedians,
  type OptimizationZoneStats,
} from "./optimization";

/** F-T2-11: golden-тесты формулы per-page скора. */

function metrics(overrides: Partial<TextMetrics> = {}): TextMetrics {
  return {
    charsWithSpaces: 2_000,
    charsWithoutSpaces: 1_700,
    words: 300,
    sentences: 20,
    avgWordLength: 5.67,
    avgSentenceLength: 15,
    uniqueLemmas: 150,
    maxLemmaFrequency: 4,
    classicNausea: 4,
    academicNausea: 2,
    wateriness: 0.3,
    spamminess: 0.2,
    internalUniqueness: 0.9,
    topLemmas: [],
    stopwordTokens: 90,
    totalTokens: 300,
    shingles: 298,
    uniqueShingles: 280,
    version: "1.0.0",
    ...overrides,
  };
}

function zones(overrides: Partial<OptimizationZoneStats> = {}): OptimizationZoneStats {
  return {
    lemmas: ["окна", "пвх"],
    coverage: { title: 1, h1: 1, h2: 1, body: 1 },
    phraseMatch: { title: true, h1: true, h2: true, body: true },
    densityPct: { title: 20, h1: 20, h2: 10, body: 2 },
    ...overrides,
  };
}

function medians(overrides: Partial<OptimizationMedians> = {}): OptimizationMedians {
  return {
    documents: 10,
    titlePx: 500,
    words: 300,
    h1Count: 1,
    h2Count: 3,
    titleCoverage: 1,
    h1Coverage: 1,
    h2Coverage: 1,
    bodyCoverage: 1,
    densityPct: 2,
    ...overrides,
  };
}

function finding(severity: RuleFinding["severity"], id = "title_missing"): RuleFinding {
  return { ruleId: id, severity, url: "https://site.test/", message: id, data: {} };
}

function input(overrides: Partial<OptimizationInput> = {}): OptimizationInput {
  return {
    page: {
      title: "Купить окна ПВХ в Москве",
      titlePx: 500,
      h1Count: 1,
      h2Count: 3,
      words: 300,
      metrics: metrics(),
    },
    zones: zones(),
    medians: medians(),
    thresholds: {
      waterMax: 65,
      nauseaMax: 8,
      academicNauseaMax: 3,
      spamMax: 60,
      minInternalUniqueness: 0.7,
      zoneDensityMax: 5,
    },
    ruleFindings: [],
    ...overrides,
  };
}

describe("scoreOptimization", () => {
  it("идеальная страница против медианы ТОП даёт 100 и не даёт рекомендаций", () => {
    const result = scoreOptimization(input());
    expect(result.value).toBe(100);
    expect(result.relevance).toBe(100);
    expect(result.technical).toBe(100);
    expect(result.rulePenalty).toBe(0);
    expect(result.components.map((entry) => entry.score)).toEqual([1, 1, 1, 1]);
    expect(result.recommendations).toEqual([]);
  });

  it("слабая страница без ТОП: абсолютные пороги и штраф правил", () => {
    const result = scoreOptimization(
      input({
        page: {
          title: null,
          titlePx: null,
          h1Count: 0,
          h2Count: 0,
          words: 50,
          metrics: metrics({
            wateriness: 0.9,
            spamminess: 0.8,
            maxLemmaFrequency: 12,
            classicNausea: 12,
            academicNausea: 3.46,
            internalUniqueness: 0.2,
          }),
        },
        zones: zones({
          coverage: { title: 0, h1: 0, h2: 0, body: 0 },
          phraseMatch: { title: false, h1: false, h2: false, body: false },
          densityPct: { title: 0, h1: 0, h2: 0, body: 0 },
        }),
        medians: null,
        ruleFindings: [finding("critical"), finding("warning"), finding("info")],
      }),
    );

    expect(result.components.map((entry) => entry.score)).toEqual([0, 0, 0, 0.1833]);
    expect(result.relevance).toBe(5.5);
    expect(result.rulePenalty).toBe(15);
    expect(result.technical).toBe(85);
    // round(5.5 × 0.7 + 85 × 0.3) = round(29.35) = 29
    expect(result.value).toBe(29);
    expect(result.recommendations.length).toBeGreaterThan(0);
    expect(result.recommendations[0]?.id).toBe("title_query");
  });

  it("медиана ТОП используется, когда абсолютный диапазон промахивается", () => {
    const absolute = scoreOptimization(
      input({ page: { ...input().page, titlePx: 700 }, medians: null }),
    );
    const versusMedian = scoreOptimization(
      input({ page: { ...input().page, titlePx: 700 }, medians: medians({ titlePx: 700 }) }),
    );
    const titleAbsolute = absolute.components[0]!;
    const titleMedian = versusMedian.components[0]!;
    expect(titleAbsolute.checks.find((entry) => entry.id === "title_length")?.score).toBe(0);
    expect(titleMedian.checks.find((entry) => entry.id === "title_length")?.score).toBe(0.5);
    expect(titleMedian.checks.find((entry) => entry.id === "title_length")?.source).toBe(
      "serp_median",
    );
  });

  it("штраф правил ограничен сверху", () => {
    const findings = Array.from({ length: 10 }, () => finding("critical"));
    const result = scoreOptimization(input({ ruleFindings: findings }));
    expect(result.rulePenalty).toBe(OPTIMIZATION_RULE_PENALTY.max);
    expect(result.technical).toBe(100 - OPTIMIZATION_RULE_PENALTY.max);
  });

  it("переоптимизация по плотности снижает body-компонент", () => {
    const dense = scoreOptimization(
      input({
        zones: zones({ densityPct: { title: 20, h1: 20, h2: 10, body: 15 } }),
        medians: medians({ densityPct: 2 }),
      }),
    );
    const normal = scoreOptimization(input());
    expect(dense.components[3]!.score).toBeLessThan(normal.components[3]!.score);
    expect(dense.recommendations.map((entry) => entry.id)).toContain("body_density");
  });
});
