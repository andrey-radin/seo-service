import { describe, expect, it } from "vitest";
import {
  buildNeuroDashboardModel,
  buildNeuroExportCsv,
  preferredFreqRegions,
  toPromptCheckLite,
} from "./neuro-dashboard";

const SET = {
  id: "set-1",
  name: "Основной",
  brand: "Т-Банк",
  domain: "tbank.ru",
  region: "213",
};

describe("toPromptCheckLite", () => {
  it("достаёт первый offset бренда и конкурентов из jsonb-упоминаний", () => {
    const lite = toPromptCheckLite({
      promptId: "p1",
      engine: "chatgpt",
      status: "ok",
      brandMentions: { count: 2, positions: [500, 900] },
      competitorMentions: {
        Сбер: { count: 3, positions: [100, 400] },
        ВТБ: { count: 1, positions: [50] },
        "без позиций": { count: 1 },
      },
      siteCited: true,
      sentimentScore: 0.4,
    });
    expect(lite.brandMentioned).toBe(true);
    expect(lite.brandFirstPos).toBe(500);
    expect(lite.competitorFirstPos).toEqual({ Сбер: 100, ВТБ: 50 });
    expect(lite.sentimentScore).toBe(0.4);
    expect(lite.siteCited).toBe(true);
  });

  it("нулевые упоминания → brandMentioned false, позиций нет", () => {
    const lite = toPromptCheckLite({
      promptId: "p1",
      engine: "yandex",
      status: "ok",
      brandMentions: { count: 0, positions: [] },
      competitorMentions: {},
      siteCited: false,
      sentimentScore: null,
    });
    expect(lite.brandMentioned).toBe(false);
    expect(lite.brandFirstPos).toBeNull();
    expect(lite.sentimentScore).toBeNull();
  });
});

describe("preferredFreqRegions", () => {
  it("регион набора первым, затем регион проекта, без дублей и пустых", () => {
    expect(preferredFreqRegions(" 213 ", "213")).toEqual(["213"]);
    expect(preferredFreqRegions("moscow", "213")).toEqual(["moscow", "213"]);
    expect(preferredFreqRegions(null, "")).toEqual([]);
    expect(preferredFreqRegions(undefined, "  ")).toEqual([]);
  });
});

describe("buildNeuroDashboardModel", () => {
  const base = {
    sets: [SET],
    latestChecks: [
      toPromptCheckLite({
        promptId: "p1",
        promptText: "Какой банк лучше",
        setId: SET.id,
        engine: "chatgpt",
        status: "ok",
        brandMentions: { count: 1, positions: [200] },
        competitorMentions: { Сбер: { count: 1, positions: [100] } },
        siteCited: true,
        sentimentScore: 0.5,
      }),
      toPromptCheckLite({
        promptId: "p1",
        promptText: "Какой банк лучше",
        setId: SET.id,
        engine: "yandex",
        status: "ok",
        brandMentions: { count: 0, positions: [] },
        competitorMentions: { Сбер: { count: 2, positions: [50] } },
        siteCited: false,
        sentimentScore: null,
      }),
    ],
    prevWindow: new Map<string, { ok: number; mentioned: number }>([
      ["p1", { ok: 2, mentioned: 1 }],
    ]),
    currentWindow: new Map<string, { ok: number; mentioned: number }>([
      ["p1", { ok: 2, mentioned: 1 }],
    ]),
    engineCurrent: [
      { engine: "chatgpt", mentionRate: 0.6, citationRate: 0.3, sov: 0.2, geoRank: 50, sentimentScore: 0.4, promptsChecked: 10 },
      { engine: "yandex", mentionRate: 0.4, citationRate: 0.1, sov: 0.1, geoRank: 40, sentimentScore: null, promptsChecked: 10 },
    ],
    enginePrevious: [
      { engine: "chatgpt", mentionRate: 0.5, citationRate: 0.3, sov: 0.2, geoRank: 50, sentimentScore: null, promptsChecked: 10 },
    ],
    wordstatByPhrase: new Map<string, number>([["какой банк лучше", 500]]),
    promptMeta: new Map<string, { text: string; setName: string }>([
      ["p1", { text: "Какой банк лучше", setName: "Основной" }],
    ]),
  };

  it("собирает движки с дельтами и промпты с частотой и трендом", () => {
    const model = buildNeuroDashboardModel(base);
    const chatgpt = model.engines.find((row) => row.engine === "chatgpt")!;
    expect(chatgpt.mentionRate).toBeCloseTo(0.6, 4);
    expect(chatgpt.mentionRateDelta).toBeCloseTo(0.1, 4);
    const yandex = model.engines.find((row) => row.engine === "yandex")!;
    expect(yandex.mentionRateDelta).toBeNull();

    expect(model.weighted.value).toBeCloseTo(0.5, 4);
    expect(model.weighted.covered).toBe(1);
    expect(model.weighted.total).toBe(1);
    // Предыдущее окно: 1 упоминание из 2 проверок при той же частоте.
    expect(model.weightedPrev.value).toBeCloseTo(0.5, 4);
    expect(model.periodDays).toBe(30);

    const p1 = model.prompts[0]!;
    expect(p1.text).toBe("Какой банк лучше");
    expect(p1.setName).toBe("Основной");
    expect(p1.freq).toBe(500);
    expect(p1.mentionRate).toBeCloseTo(0.5, 4);
    expect(p1.citationRate).toBeCloseTo(0.5, 4);
    expect(p1.brandRank).toBe(2); // Сбер(100) раньше бренда(200) в chatgpt
    expect(p1.mentionRatePrev).toBeCloseTo(0.5, 4);
    expect(p1.mentionRateDelta).toBeCloseTo(0, 4);
  });

  it("CSV-экспорт содержит секции движков и промптов и экранирует значения", () => {
    const model = buildNeuroDashboardModel({
      ...base,
      promptMeta: new Map([["p1", { text: "Какой банк лучше, \"срочно\"", setName: "Основной" }]]),
    });
    const csv = buildNeuroExportCsv(model);
    expect(csv).toContain("# Движки");
    expect(csv).toContain("engine,mention_rate,citation_rate,sov,geo_rank,sentiment,delta_mention");
    expect(csv).toContain("chatgpt,0.6,0.3,0.2");
    expect(csv).toContain("# Промпты (период 30 дн.)");
    // Кавычки внутри текста экранируются удвоением.
    expect(csv).toContain('"Какой банк лучше, ""срочно"""');;
  });

  it("промпты без ok-чеков попадают с mentionRate null и freq null", () => {
    const model = buildNeuroDashboardModel({
      ...base,
      latestChecks: [],
      promptMeta: new Map([["p9", { text: "Пустой промпт", setName: "Основной" }]]),
    });
    const p9 = model.prompts.find((row) => row.promptId === "p9")!;
    expect(p9.mentionRate).toBeNull();
    expect(p9.freq).toBeNull();
    expect(p9.engines).toBe(0);
  });
});
