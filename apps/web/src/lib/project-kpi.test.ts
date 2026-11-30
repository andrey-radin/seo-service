import { describe, expect, it } from "vitest";
import { buildProjectKpiSummary, type KpiTrafficRow, type KpiPositionRow } from "./project-kpi";

const traffic: KpiTrafficRow[] = [
  { date: "2026-09-01", sessions: 100, users: 80, goals: { lead: 2 } },
  { date: "2026-09-02", sessions: 120, users: 90, goals: { lead: 3 } },
  { date: "2026-10-01", sessions: 150, users: 110, goals: { lead: 4, sale: 1 } },
  { date: "2026-10-02", sessions: 180, users: 130, goals: { lead: 6, sale: 1 } },
];

const positions: KpiPositionRow[] = [
  { keywordId: "k1", phrase: "seo", date: "2026-09-01", organicPosition: 20 },
  { keywordId: "k1", phrase: "seo", date: "2026-10-01", organicPosition: 8 },
  { keywordId: "k2", phrase: "audit", date: "2026-09-01", organicPosition: 5 },
  { keywordId: "k2", phrase: "audit", date: "2026-10-01", organicPosition: 15 },
];

describe("buildProjectKpiSummary", () => {
  it("compares equal 28-day windows and aggregates goals", () => {
    const summary = buildProjectKpiSummary({ traffic, positions, now: new Date("2026-10-03T00:00:00Z") });
    expect(summary.traffic).toMatchObject({
      currentSessions: 330,
      previousSessions: 220,
      sessionsDeltaPct: 50,
      currentUsers: 240,
      previousUsers: 170,
      goals: { lead: 10, sale: 2 },
    });
    expect(summary.positions).toMatchObject({
      tracked: 2,
      top10: 1,
      averagePosition: 11.5,
      previousAveragePosition: 12.5,
      improved: 1,
      declined: 1,
    });
    expect(summary.notes).toContain("Позиции: сравниваются два последних снимка каждого запроса.");
  });

  it("returns null metrics instead of invented zeroes for empty sources", () => {
    const summary = buildProjectKpiSummary({ traffic: [], positions: [], now: new Date("2026-10-03T00:00:00Z") });
    expect(summary.traffic.currentSessions).toBeNull();
    expect(summary.traffic.goals).toEqual({});
    expect(summary.positions.tracked).toBeNull();
    expect(summary.notes).toContain("Метрика: данных за выбранные окна нет.");
  });
});
