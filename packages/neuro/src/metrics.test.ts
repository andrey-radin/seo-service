import { describe, expect, it } from "vitest";
import { summarizeSpot, type SpotCheckRow } from "./metrics";
import type { NeuroEngine } from "./types";

function row(overrides: Partial<SpotCheckRow> = {}): SpotCheckRow {
  return {
    engine: "yandex" as NeuroEngine,
    status: "ok",
    brandMentioned: false,
    siteCited: false,
    siteSourcePosition: null,
    ...overrides,
  };
}

describe("summarizeSpot: интервалы Уилсона", () => {
  it("mentionRateCi/citationRateCi считаются по ok-проверкам", () => {
    const rows: SpotCheckRow[] = [
      ...Array.from({ length: 6 }, () =>
        row({ brandMentioned: true, siteCited: true, siteSourcePosition: 1 }),
      ),
      ...Array.from({ length: 14 }, () => row()),
    ];
    const summary = summarizeSpot(rows);
    expect(summary.ok).toBe(20);
    expect(summary.mentionRate).toBe(0.3);
    expect(summary.mentionRateCi!.low).toBeGreaterThan(0.14);
    expect(summary.mentionRateCi!.low).toBeLessThan(0.15);
    expect(summary.mentionRateCi!.high).toBeGreaterThan(0.51);
    expect(summary.mentionRateCi!.high).toBeLessThan(0.53);
    expect(summary.citationRateCi).toEqual(summary.mentionRateCi);
  });

  it("per-engine CI; ok=0 → null", () => {
    const summary = summarizeSpot([
      row({ engine: "gemini" as NeuroEngine, status: "captcha" }),
      row({ engine: "gemini" as NeuroEngine, status: "unavailable" }),
    ]);
    const gemini = summary.perEngine.find((entry) => entry.engine === "gemini");
    expect(gemini?.ok).toBe(0);
    expect(gemini?.mentionRateCi).toBeNull();
    expect(gemini?.citationRateCi).toBeNull();
    expect(summary.mentionRateCi).toBeNull();
  });
});
