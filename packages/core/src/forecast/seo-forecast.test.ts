import { describe, expect, it } from "vitest";
import { computeSeoForecast, type SeoForecastInput } from "./seo-forecast";

const completeInput: SeoForecastInput = {
  queryFrequency: 1_000,
  businessValue: 80,
  currentPosition: 11,
  domainAuthority: 50,
  effort: 5,
  baselineClicks: 20,
  competitorStrength: 50,
};

describe("computeSeoForecast", () => {
  it.each([
    ["queryFrequency", { queryFrequency: null }],
    ["baselineClicks", { baselineClicks: undefined }],
  ] as const)("returns no click forecast when %s is missing", (_signal, missing) => {
    const result = computeSeoForecast({ ...completeInput, ...missing });

    expect(result.clickRanges).toBeNull();
    expect(result.missingSignals).toContain(_signal);
    expect(result.confidence).toBe("low");
  });

  it("uses the disclosed deterministic formula for a complete input", () => {
    const result = computeSeoForecast(completeInput);

    expect(result.clickRanges).toEqual({
      conservative: { min: 20, max: 75 },
      base: { min: 20, max: 84 },
      upside: { min: 20, max: 90 },
    });
    expect(result.priorityScore).toBe(2);
    expect(result.confidence).toBe("high");
    expect(result.missingSignals).toEqual([]);
    expect(result.assumptions).toEqual(expect.arrayContaining([
      expect.stringContaining("30 days"),
      expect.stringContaining("CTR"),
      expect.stringContaining("50%"),
      expect.stringContaining("80%"),
      expect.stringContaining("100%"),
    ]));
  });

  it("forecasts more clicks and priority for a stronger domain at equal effort", () => {
    const low = computeSeoForecast({ ...completeInput, currentPosition: 15, domainAuthority: 20 });
    const high = computeSeoForecast({ ...completeInput, currentPosition: 15, domainAuthority: 80 });

    expect(high.clickRanges!.base.max).toBeGreaterThan(low.clickRanges!.base.max);
    expect(high.priorityScore).toBeGreaterThan(low.priorityScore!);
  });

  it("trades additional upside from effort against priority efficiency", () => {
    const lowEffort = computeSeoForecast({ ...completeInput, effort: 2, businessValue: 100 });
    const highEffort = computeSeoForecast({ ...completeInput, effort: 8, businessValue: 100 });

    expect(highEffort.clickRanges!.upside.max).toBeGreaterThan(lowEffort.clickRanges!.upside.max);
    expect(highEffort.priorityScore).toBeLessThan(lowEffort.priorityScore!);
  });

  it("reduces the forecast when competitor strength increases", () => {
    const weakCompetitors = computeSeoForecast({ ...completeInput, competitorStrength: 0 });
    const strongCompetitors = computeSeoForecast({ ...completeInput, competitorStrength: 100 });

    expect(strongCompetitors.clickRanges!.base.max).toBeLessThan(
      weakCompetitors.clickRanges!.base.max,
    );
    expect(strongCompetitors.priorityScore).toBeLessThan(weakCompetitors.priorityScore!);
  });

  it("uses explicit neutral defaults and low confidence when forecast signals are absent", () => {
    const result = computeSeoForecast({
      queryFrequency: 1_000,
      businessValue: 80,
      currentPosition: null,
      domainAuthority: null,
      effort: undefined,
      baselineClicks: 20,
    });

    expect(result.confidence).toBe("low");
    expect(result.missingSignals).toEqual(expect.arrayContaining([
      "currentPosition",
      "domainAuthority",
      "effort",
      "competitorStrength",
    ]));
    expect(result.assumptions).toEqual(expect.arrayContaining([
      expect.stringContaining("currentPosition=20"),
      expect.stringContaining("domainAuthority=50"),
      expect.stringContaining("effort=5"),
      expect.stringContaining("competitorStrength=50"),
    ]));
  });

  it("keeps click confidence separate from a missing business value", () => {
    const result = computeSeoForecast({ ...completeInput, businessValue: null });

    expect(result.clickRanges).not.toBeNull();
    expect(result.confidence).toBe("high");
    expect(result.priorityScore).toBeNull();
    expect(result.missingSignals).toContain("businessValue");
  });

  it("treats an out-of-period baseline and non-finite frequency as missing", () => {
    const mismatchedBaseline = computeSeoForecast({ ...completeInput, baselineClicks: 2_000 });
    const invalidFrequency = computeSeoForecast({ ...completeInput, queryFrequency: Number.NaN });

    expect(mismatchedBaseline.clickRanges).toBeNull();
    expect(mismatchedBaseline.missingSignals).toContain("baselineClicks");
    expect(invalidFrequency.clickRanges).toBeNull();
    expect(invalidFrequency.missingSignals).toContain("queryFrequency");
  });

  it("returns a zero range and priority for zero frequency", () => {
    const result = computeSeoForecast({ ...completeInput, queryFrequency: 0, baselineClicks: 0 });

    expect(result.clickRanges).toEqual({
      conservative: { min: 0, max: 0 },
      base: { min: 0, max: 0 },
      upside: { min: 0, max: 0 },
    });
    expect(result.priorityScore).toBe(0);
  });

  it("keeps every numeric output finite, ordered and bounded for extreme inputs", () => {
    const result = computeSeoForecast({
      queryFrequency: Number.MAX_VALUE,
      businessValue: 1_000_000,
      currentPosition: -10,
      domainAuthority: 1_000_000,
      effort: 1_000_000,
      baselineClicks: 0,
      competitorStrength: -100,
    });
    const ranges = Object.values(result.clickRanges!);

    for (const range of ranges) {
      expect(Number.isFinite(range.min)).toBe(true);
      expect(Number.isFinite(range.max)).toBe(true);
      expect(range.min).toBeGreaterThanOrEqual(0);
      expect(range.max).toBeLessThanOrEqual(Number.MAX_VALUE);
      expect(range.min).toBeLessThanOrEqual(range.max);
    }
    expect(ranges[0]!.max).toBeLessThanOrEqual(ranges[1]!.max);
    expect(ranges[1]!.max).toBeLessThanOrEqual(ranges[2]!.max);
    expect(result.priorityScore).toBeGreaterThanOrEqual(0);
    expect(result.priorityScore).toBeLessThanOrEqual(100);
  });

  it("is deterministic and does not mutate its input", () => {
    const input = Object.freeze({ ...completeInput });
    const first = computeSeoForecast(input);
    const second = computeSeoForecast(input);

    expect(second).toEqual(first);
    expect(input).toEqual(completeInput);
  });
});
