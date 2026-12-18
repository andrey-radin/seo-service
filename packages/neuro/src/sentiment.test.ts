import { describe, expect, it } from "vitest";
import {
  isSentiment,
  isSentimentAssessment,
  normalizeSentimentAspects,
  SENTIMENT_ASPECT_KEYS,
} from "./sentiment";

describe("sentiment (спека neuro-sentiment)", () => {
  it("isSentiment принимает только известные значения", () => {
    expect(isSentiment("positive")).toBe(true);
    expect(isSentiment("mixed")).toBe(true);
    expect(isSentiment("bogus")).toBe(false);
    expect(isSentiment(null)).toBe(false);
    expect(isSentiment(1)).toBe(false);
  });

  it("normalizeSentimentAspects отбрасывает неизвестные ключи и невалидные значения", () => {
    const aspects = normalizeSentimentAspects({
      price: { sentiment: "negative", note: "дорого" },
      quality: { sentiment: "positive" },
      hacker: { sentiment: "positive", note: "x" },
      support: "negative",
      features: { sentiment: "bogus", note: "y" },
    });
    expect(Object.keys(aspects).sort()).toEqual(["price", "quality"]);
    expect(aspects.price).toEqual({ sentiment: "negative", note: "дорого" });
    expect(aspects.quality).toEqual({ sentiment: "positive", note: null });
  });

  it("normalizeSentimentAspects: не-объект → {}", () => {
    expect(normalizeSentimentAspects(null)).toEqual({});
    expect(normalizeSentimentAspects("x")).toEqual({});
    expect(normalizeSentimentAspects([1, 2])).toEqual({});
  });

  it("note обрезается до 300 символов, пустой → null", () => {
    const long = "x".repeat(400);
    const aspects = normalizeSentimentAspects({
      price: { sentiment: "negative", note: long },
      quality: { sentiment: "positive", note: "   " },
    });
    expect(aspects.price?.note).toHaveLength(300);
    expect(aspects.quality?.note).toBeNull();
  });

  it("isSentimentAssessment проверяет диапазон score", () => {
    expect(isSentimentAssessment({ sentiment: "positive", score: 0.5 })).toBe(true);
    expect(isSentimentAssessment({ sentiment: "positive", score: -1 })).toBe(true);
    expect(isSentimentAssessment({ sentiment: "positive", score: 1.5 })).toBe(false);
    expect(isSentimentAssessment({ sentiment: "bogus", score: 0 })).toBe(false);
    expect(isSentimentAssessment(null)).toBe(false);
  });

  it("SENTIMENT_ASPECT_KEYS покрывает все заявленные аспекты", () => {
    expect([...SENTIMENT_ASPECT_KEYS].sort()).toEqual(
      ["features", "price", "quality", "reputation", "support"].sort(),
    );
  });
});
