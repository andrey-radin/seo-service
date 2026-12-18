import { describe, expect, it } from "vitest";
import { buildSemanticPagePlan, type SemanticPlanningRow } from "./semantic-plan";

const NOW = new Date("2026-11-28T12:00:00.000Z");

function row(overrides: Partial<SemanticPlanningRow> = {}): SemanticPlanningRow {
  return {
    phrase: "seo аудит",
    source: "wordstat",
    collectedAt: new Date("2026-11-27T12:00:00.000Z"),
    shows: 120,
    intent: "informational",
    commerciality: 20,
    competition: 40,
    used: false,
    ...overrides,
  };
}

describe("buildSemanticPagePlan", () => {
  it("filters stale, low-show and already-used queries before merging duplicates", () => {
    const result = buildSemanticPagePlan([
      row(),
      row({ phrase: " SEO  аудит ", source: "webmaster", collectedAt: new Date("2026-11-28T11:00:00.000Z"), shows: 240 }),
      row({ phrase: "устаревший запрос", collectedAt: new Date("2026-11-01T12:00:00.000Z") }),
      row({ phrase: "редкий запрос", shows: 2 }),
      row({ phrase: "занятый запрос", used: true }),
      row({ phrase: "без показов", shows: null }),
    ], { now: NOW });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      phrase: "seo аудит",
      shows: 240,
      source: "webmaster",
      collectedAt: "2026-11-28T11:00:00.000Z",
    });
    expect(result.excluded).toEqual(expect.arrayContaining([
      expect.objectContaining({ phrase: "устаревший запрос", reason: "stale" }),
      expect.objectContaining({ phrase: "редкий запрос", reason: "below_min_shows" }),
      expect.objectContaining({ phrase: "занятый запрос", reason: "already_used" }),
      expect.objectContaining({ phrase: "без показов", reason: "shows_unavailable" }),
    ]));
    expect(result.summary).toMatchObject({ considered: 6, included: 1, stale: 1, lowShows: 1, used: 1, merged: 1 });
  });

  it("infers intent and assigns deterministic priority from measured demand and competition", () => {
    const result = buildSemanticPagePlan([
      row({ phrase: "заказать seo аудит", shows: 900, intent: null, commerciality: 90, competition: 20 }),
      row({ phrase: "что такое seo", shows: 500, intent: null, commerciality: 0, competition: 10 }),
      row({ phrase: "seo услуги", shows: 50, intent: "commercial", commerciality: 70, competition: 90 }),
    ], { now: NOW });

    expect(result.entries.map((entry) => entry.phrase)).toEqual([
      "заказать seo аудит",
      "что такое seo",
      "seo услуги",
    ]);
    expect(result.entries[0]).toMatchObject({ intent: "commercial", priority: 1 });
    expect(result.entries[1]).toMatchObject({ intent: "informational" });
    expect(result.entries[2]).toMatchObject({ intent: "commercial", priority: 3 });
    expect(result.entries.every((entry) => Number.isFinite(entry.score))).toBe(true);
  });

  it("applies the limit after sorting and preserves an honest empty result", () => {
    const limited = buildSemanticPagePlan([
      row({ phrase: "a", shows: 10 }),
      row({ phrase: "b", shows: 100 }),
      row({ phrase: "c", shows: 50 }),
    ], { now: NOW, limit: 2 });
    expect(limited.entries.map((entry) => entry.phrase)).toEqual(["b", "c"]);

    expect(buildSemanticPagePlan([], { now: NOW })).toEqual({
      entries: [],
      excluded: [],
      summary: { considered: 0, included: 0, excluded: 0, stale: 0, lowShows: 0, used: 0, merged: 0 },
    });
  });
});
