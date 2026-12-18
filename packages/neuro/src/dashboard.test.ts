import { describe, expect, it } from "vitest";
import {
  aggregateEngineMetrics,
  brandRankOf,
  buildPromptPerformance,
  diffEngineMetrics,
  normalizePhraseKey,
  pickWordstatShows,
  weightedVisibility,
  type EngineMetricInput,
  type PromptCheckLite,
  type WordstatFreqRow,
} from "./dashboard";

function metric(partial: Partial<EngineMetricInput> & { engine: string }): EngineMetricInput {
  return {
    mentionRate: null,
    citationRate: null,
    sov: null,
    geoRank: null,
    sentimentScore: null,
    promptsChecked: 0,
    ...partial,
  };
}

describe("aggregateEngineMetrics", () => {
  it("взвешивает метрики по promptsChecked и пропускает null", () => {
    const rows = aggregateEngineMetrics([
      metric({ engine: "chatgpt", mentionRate: 0.5, citationRate: 0.2, sov: 0.1, geoRank: 40, promptsChecked: 10, sentimentScore: 0.4, setId: "s1" }),
      metric({ engine: "chatgpt", mentionRate: 1.0, citationRate: null, sov: null, geoRank: null, promptsChecked: 30, sentimentScore: -0.2, setId: "s2" }),
      metric({ engine: "yandex", mentionRate: 0.25, promptsChecked: 20 }),
    ]);
    const chatgpt = rows.find((row) => row.engine === "chatgpt")!;
    // (0.5*10 + 1.0*30) / 40 = 0.875
    expect(chatgpt.mentionRate).toBeCloseTo(0.875, 4);
    // citationRate: только первая строка → 0.2
    expect(chatgpt.citationRate).toBeCloseTo(0.2, 4);
    expect(chatgpt.sov).toBeCloseTo(0.1, 4);
    expect(chatgpt.geoRank).toBeCloseTo(40, 4);
    // sentiment: (0.4*10 + -0.2*30)/40 = -0.05
    expect(chatgpt.sentimentScore).toBeCloseTo(-0.05, 4);
    expect(chatgpt.promptsChecked).toBe(40);
    expect(chatgpt.sets).toBe(2);
    const yandex = rows.find((row) => row.engine === "yandex")!;
    expect(yandex.mentionRate).toBeCloseTo(0.25, 4);
    expect(yandex.citationRate).toBeNull();
  });

  it("движок без метрик даёт null, а не 0", () => {
    const rows = aggregateEngineMetrics([metric({ engine: "grok", promptsChecked: 5 })]);
    expect(rows[0]!.mentionRate).toBeNull();
    expect(rows[0]!.citationRate).toBeNull();
  });
});

describe("diffEngineMetrics", () => {
  it("считает дельты по движкам и null при отсутствии пары", () => {
    const current = aggregateEngineMetrics([
      metric({ engine: "chatgpt", mentionRate: 0.6, citationRate: 0.3, sov: 0.2, geoRank: 50, promptsChecked: 10 }),
      metric({ engine: "claude", mentionRate: 0.1, promptsChecked: 5 }),
    ]);
    const previous = aggregateEngineMetrics([
      metric({ engine: "chatgpt", mentionRate: 0.4, citationRate: 0.3, sov: null, geoRank: null, promptsChecked: 10 }),
    ]);
    const rows = diffEngineMetrics(current, previous);
    const chatgpt = rows.find((row) => row.engine === "chatgpt")!;
    expect(chatgpt.mentionRateDelta).toBeCloseTo(0.2, 4);
    expect(chatgpt.citationRateDelta).toBeCloseTo(0, 4);
    expect(chatgpt.sovDelta).toBeNull(); // previous sov = null → сравнивать не с чем
    const claude = rows.find((row) => row.engine === "claude")!;
    expect(claude.mentionRateDelta).toBeNull();
  });
});

function check(partial: Partial<PromptCheckLite> & { promptId: string; engine: string }): PromptCheckLite {
  return {
    status: "ok",
    brandMentioned: false,
    siteCited: false,
    brandFirstPos: null,
    competitorFirstPos: {},
    sentimentScore: null,
    ...partial,
  };
}

describe("brandRankOf", () => {
  it("ранг = 1 + число сущностей с более ранним первым упоминанием", () => {
    // бренд на позиции 500, конкуренты на 100 и 300 → ранг 3
    expect(brandRankOf(500, { "Сбер": 100, "ВТБ": 300 })).toBe(3);
    // конкурент позже бренда не влияет
    expect(brandRankOf(100, { "Сбер": 500 })).toBe(1);
    // бренд не упомянут → null
    expect(brandRankOf(null, { "Сбер": 100 })).toBeNull();
    // равные позиции — конкурент не «раньше»
    expect(brandRankOf(100, { "Сбер": 100 })).toBe(1);
  });
});

describe("buildPromptPerformance", () => {
  it("считает доли по ok-проверкам и ранг бренда", () => {
    const rows = buildPromptPerformance([
      check({ promptId: "p1", engine: "chatgpt", brandMentioned: true, siteCited: true, brandFirstPos: 200, competitorFirstPos: { "Сбер": 100 }, sentimentScore: 0.5 }),
      check({ promptId: "p1", engine: "yandex", brandMentioned: false, siteCited: false, brandFirstPos: null, competitorFirstPos: { "Сбер": 50 } }),
      check({ promptId: "p2", engine: "chatgpt", brandMentioned: true, brandFirstPos: 10, competitorFirstPos: {} }),
    ]);
    const p1 = rows.find((row) => row.promptId === "p1")!;
    expect(p1.ok).toBe(2);
    expect(p1.engines).toBe(2);
    expect(p1.mentionRate).toBeCloseTo(0.5, 4);
    expect(p1.citationRate).toBeCloseTo(0.5, 4);
    // chatgpt: Сбер(100) раньше бренда(200) → ранг 2; yandex бренд не упомянут → не считается
    expect(p1.brandRank).toBe(2);
    expect(p1.sentimentScore).toBeCloseTo(0.5, 4);
    const p2 = rows.find((row) => row.promptId === "p2")!;
    expect(p2.mentionRate).toBeCloseTo(1, 4);
    expect(p2.brandRank).toBe(1);
    expect(p2.sentimentScore).toBeNull();
  });

  it("агрегирует brandRank как медиану по движкам, где бренд упомянут", () => {
    const rows = buildPromptPerformance([
      check({ promptId: "p1", engine: "a", brandMentioned: true, brandFirstPos: 100, competitorFirstPos: { x: 50 } }),
      check({ promptId: "p1", engine: "b", brandMentioned: true, brandFirstPos: 400, competitorFirstPos: { x: 50, y: 200 } }),
    ]);
    // ранги: a → 2, b → 3; среднее 2.5
    expect(rows[0]!.brandRank).toBeCloseTo(2.5, 4);
  });

  it("пустой вход → пустой выход", () => {
    expect(buildPromptPerformance([])).toEqual([]);
  });
});

describe("weightedVisibility", () => {
  it("весит mentionRate частотой и честно считает покрытие", () => {
    const result = weightedVisibility([
      { mentionRate: 1.0, freq: 100 },
      { mentionRate: 0.0, freq: 300 },
      { mentionRate: 0.5, freq: null },
      { mentionRate: null, freq: 50 },
    ]);
    // (1*100 + 0*300) / 400 = 0.25
    expect(result.value).toBeCloseTo(0.25, 4);
    expect(result.covered).toBe(2);
    expect(result.total).toBe(4);
    expect(result.freqTotal).toBe(400);
  });

  it("без частот — value null, покрытие 0", () => {
    const result = weightedVisibility([{ mentionRate: 0.5, freq: null }]);
    expect(result.value).toBeNull();
    expect(result.covered).toBe(0);
  });
});

describe("normalizePhraseKey + pickWordstatShows", () => {
  it("нормализует регистр и пробелы", () => {
    expect(normalizePhraseKey("  Какой   Банк\t Рекомендуешь ")).toBe("какой банк рекомендуешь");
  });

  it("выбирает строку по региону, типу частоты и свежести", () => {
    const rows: WordstatFreqRow[] = [
      { phraseKey: "k", region: "other", freqType: "phrase", shows: 10, collectedAt: 300 },
      { phraseKey: "k", region: "213", freqType: "base", shows: 999, collectedAt: 100 },
      { phraseKey: "k", region: "213", freqType: "phrase", shows: 120, collectedAt: 200 },
      { phraseKey: "k", region: "213", freqType: "phrase", shows: 130, collectedAt: 400 },
    ];
    // регион 213 + phrase + самый свежий → 130
    expect(pickWordstatShows(rows, ["213"])).toBe(130);
    // без предпочтений → phrase всё равно важнее base, свежесть решает → 130
    expect(pickWordstatShows(rows, [])).toBe(130);
    // только base в другом регионе vs phrase в «other»: регион не совпал,
    // но phrase приоритетнее → 10
    const onlyOther: WordstatFreqRow[] = [
      { phraseKey: "k", region: "other", freqType: "phrase", shows: 10, collectedAt: 1 },
      { phraseKey: "k", region: "x", freqType: "base", shows: 999, collectedAt: 2 },
    ];
    expect(pickWordstatShows(onlyOther, ["213"])).toBe(10);
    expect(pickWordstatShows([], ["213"])).toBeNull();
  });
});
