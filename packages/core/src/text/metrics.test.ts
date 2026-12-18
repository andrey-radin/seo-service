import { describe, expect, it } from "vitest";
import {
  analyzeText,
  buildShingles,
  compareWithCorpus,
  countCharsWithoutSpaces,
  evaluateTextFlags,
  jaccard,
  splitSentences,
} from "./metrics";

const TEXT = "Что купить в Москве? Купить котёл недорого и быстро.";

describe("text metrics (§17.11)", () => {
  it("counts characters with and without spaces", () => {
    expect(countCharsWithoutSpaces("a b c")).toBe(3);
    expect(countCharsWithoutSpaces("при вет  мир")).toBe(9);
  });

  it("splits sentences on terminal punctuation only", () => {
    expect(splitSentences(TEXT)).toHaveLength(2);
    expect(splitSentences("Одно предложение без точки")).toHaveLength(1);
  });

  it("computes classical/academic nausea from max lemma frequency", () => {
    const metrics = analyzeText(TEXT);
    expect(metrics.classicNausea).toBe(metrics.maxLemmaFrequency);
    expect(metrics.academicNausea).toBeCloseTo(Math.sqrt(metrics.maxLemmaFrequency), 4);
  });

  it("wateriness and spamminess are shares in [0..1]", () => {
    const metrics = analyzeText(TEXT);
    expect(metrics.wateriness).toBeGreaterThan(0);
    expect(metrics.wateriness).toBeLessThanOrEqual(1);
    expect(metrics.spamminess).toBeGreaterThan(0);
    expect(metrics.spamminess).toBeLessThanOrEqual(1);
    expect(metrics.spamminess).toBeCloseTo(1 / metrics.words, 4);
  });

  it("spamminess respects the repeat norm", () => {
    const strict = analyzeText(TEXT, { repeatNorm: 1 });
    const loose = analyzeText(TEXT, { repeatNorm: 2 });
    expect(strict.spamminess).toBeGreaterThan(loose.spamminess);
    expect(loose.spamminess).toBe(0);
  });

  it("internal uniqueness is 1 for a text without repeated shingles", () => {
    const metrics = analyzeText("альфа бета гамма дельта эпсилон дзета");
    expect(metrics.internalUniqueness).toBe(1);
  });

  it("repeated shingles reduce internal uniqueness", () => {
    const metrics = analyzeText("альфа бета гамма альфа бета гамма альфа бета гамма");
    expect(metrics.internalUniqueness).toBeLessThan(1);
  });

  it("does not throw on empty text", () => {
    const metrics = analyzeText("");
    expect(metrics.words).toBe(0);
    expect(metrics.wateriness).toBe(0);
    expect(metrics.internalUniqueness).toBe(1);
  });
});

describe("shingles and jaccard", () => {
  it("builds ordered shingles of requested size", () => {
    expect(buildShingles(["a", "b", "c", "d"], 3)).toEqual(["a b c", "b c d"]);
    expect(buildShingles([], 3)).toEqual([]);
    expect(buildShingles(["a"], 3)).toEqual(["a"]);
  });

  it("rejects invalid shingle size", () => {
    expect(() => buildShingles(["a"], 0)).toThrow();
  });

  it("jaccard is symmetric and bounded", () => {
    const left = new Set(["a", "b"]);
    const right = new Set(["b", "c"]);
    expect(jaccard(left, right)).toBeCloseTo(1 / 3, 4);
    expect(jaccard(right, left)).toBeCloseTo(1 / 3, 4);
    expect(jaccard(new Set(), new Set())).toBe(1);
  });

  it("compares a document with its own corpus", () => {
    const result = compareWithCorpus(
      ["альфа", "бета", "гамма"],
      [
        ["альфа", "бета", "гамма"],
        ["совсем", "другой", "текст"],
      ],
      3,
    );
    expect(result.maxJaccardVsDocument).toBe(1);
    expect(result.closestDocumentIndex).toBe(0);
  });
});

describe("text flags", () => {
  it("maps thresholds to flags without changing formulas", () => {
    const metrics = analyzeText(TEXT);
    const flags = evaluateTextFlags(metrics, {
      waterMax: 0,
      nauseaMax: 0,
      academicNauseaMax: 0,
      spamMax: 0,
      minInternalUniqueness: 1,
    });
    expect(flags.nauseaHigh).toBe(true);
    expect(flags.waterinessHigh).toBe(true);
    expect(flags.lowUniqueness).toBe(false);
  });
});
