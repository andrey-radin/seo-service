import { describe, expect, it } from "vitest";
import type { AiCheckRow } from "@seo/db";
import {
  brandTokens,
  buildBrandPerception,
  buildBrandPerceptionCsv,
  claimKey,
  mentionsBrand,
  splitSentences,
  toneOf,
} from "./brand-perception";

const NOW = new Date("2026-12-18T10:00:00Z");

function check(overrides: Partial<AiCheckRow> = {}): AiCheckRow {
  return {
    id: "c1",
    promptId: "p1",
    promptText: "лучшие окна",
    intentName: null,
    runId: null,
    repeat: null,
    engine: "chatgpt",
    region: null,
    checkedAt: NOW,
    answerRef: null,
    screenshotRef: null,
    answerText: null,
    sources: [],
    brandMentions: {},
    competitorMentions: {},
    siteCited: false,
    siteSourcePosition: null,
    citationQuality: "unknown",
    sentiment: null,
    sentimentScore: null,
    sentimentAspects: {},
    status: "ok",
    sessionId: null,
    ...overrides,
  };
}

describe("splitSentences / brandTokens / mentionsBrand", () => {
  it("делит ответ на предложения и отбрасывает короткие", () => {
    expect(splitSentences("Да. Acme делает окна! Цены высокие?  Что ещё…"))
      .toEqual(["Acme делает окна!", "Цены высокие?"]);
    expect(splitSentences("")).toEqual([]);
  });

  it("собирает токены бренда и домена без коротких", () => {
    const tokens = brandTokens("Acme", "acme.ru");
    expect(tokens).toEqual(["acme", "acme.ru"]);
    expect(brandTokens(null, null)).toEqual([]);
    expect(mentionsBrand("Заказал в ACME доставку", tokens)).toBe(true);
    expect(mentionsBrand("Заказал в другой компании", tokens)).toBe(false);
  });
});

describe("toneOf / claimKey", () => {
  it("различает тон предложения", () => {
    expect(toneOf("Качество плохое, поддержка медленная")).toBe("negative");
    expect(toneOf("Очень удобный и быстрый сервис")).toBe("positive");
    expect(toneOf("Удобный сервис, но цена дорогая")).toBe("mixed");
    expect(toneOf("Компания работает с 2010 года")).toBe("neutral");
  });

  it("нормализует тезис для дедупа", () => {
    expect(claimKey("  Цены ВЫСОКИЕ, но качество хорошее! ")).toBe("цены высокие, но качество хорошее");
    expect(claimKey("Ёлка")).toBe("елка");
  });
});

describe("buildBrandPerception", () => {
  const checks = [
    check({
      id: "c1",
      answerText:
        "Acme предлагает быструю доставку. У Acme монтаж стоит дорого, есть проблемы с поддержкой. Погода хорошая.",
      sentiment: "positive",
      sentimentScore: 0.5,
      sentimentAspects: {
        price: { sentiment: "negative" },
        support: { sentiment: "positive" },
      },
    }),
    check({
      id: "c2",
      engine: "perplexity",
      answerText: "У Acme монтаж стоит дорого, есть проблемы с поддержкой.",
      sentiment: "negative",
      sentimentScore: -0.5,
    }),
    check({ id: "c3", answerText: null, sentiment: null }),
  ];

  it("агрегирует тезисы, тон, движки и аспекты", () => {
    const report = buildBrandPerception("p1", checks, {
      periodDays: 30,
      brand: "Acme",
      domain: "acme.ru",
      now: () => NOW,
    });
    expect(report.checks).toEqual({ total: 3, withText: 2, mentioning: 2 });
    expect(report.sentiment).toEqual({ positive: 1, negative: 1, neutral: 0, mixed: 0, unknown: 1 });
    expect(report.storedScoreAvg).toBe(0);
    expect(report.aspects).toEqual([
      { aspect: "price", mentions: 1, score: -1 },
      { aspect: "support", mentions: 1, score: 1 },
    ]);
    expect(report.claims).toHaveLength(2);
    const negative = report.claims[0]!;
    expect(negative).toMatchObject({ tone: "negative", count: 2 });
    expect(negative.engines).toEqual(["chatgpt", "perplexity"]);
    expect(negative.examples).toHaveLength(1);
    expect(report.claims[1]).toMatchObject({ tone: "positive", count: 1 });
    expect(report.notes.join(" ")).toContain("эвристикой");
  });

  it("minMentions фильтрует, limit ограничивает", () => {
    const report = buildBrandPerception("p1", checks, {
      periodDays: 30,
      brand: "Acme",
      minMentions: 2,
      limit: 1,
      now: () => NOW,
    });
    expect(report.claims.map((claim) => claim.count)).toEqual([2]);
  });

  it("пустые данные честно помечаются заметками", () => {
    const empty = buildBrandPerception("p1", [], { periodDays: 7, now: () => NOW });
    expect(empty.claims).toEqual([]);
    expect(empty.storedScoreAvg).toBeNull();
    expect(empty.notes.join(" ")).toContain("успешных нейро-проверок за период нет");
    expect(empty.notes.join(" ")).toContain("бренд и домен неизвестны");

    const noText = buildBrandPerception("p1", [check({ answerText: null })], {
      periodDays: 7,
      brand: "Acme",
      now: () => NOW,
    });
    expect(noText.notes.join(" ")).toContain("ответы не сохранены");
  });

  it("CSV: заголовок и экранирование", () => {
    const report = buildBrandPerception("p1", checks, {
      periodDays: 30,
      brand: "Acme",
      now: () => NOW,
    });
    const csv = buildBrandPerceptionCsv(report);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("claim,tone,count,engines,example,prompts");
    expect(lines[1]).toContain("negative");
    expect(csv).toContain('"У Acme монтаж стоит дорого, есть проблемы с поддержкой."');
  });
});
