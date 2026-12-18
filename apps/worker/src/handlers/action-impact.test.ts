import { describe, expect, it } from "vitest";
import type { NeuroMetricDailyRow, PositionSnapshotRow, TrafficDailyRow } from "@seo/db";
import {
  buildActionImpact,
  buildActionImpactCsv,
  isDay,
  shiftDay,
  todayKey,
} from "./action-impact";

const NOW = new Date("2026-12-18T10:00:00Z");

function position(date: string, organicPosition: number | null): PositionSnapshotRow {
  return {
    keywordId: "k1",
    phrase: "окна",
    date,
    engine: "yandex",
    region: "213",
    device: "desktop",
    organicPosition,
    rankingUrl: null,
    ourUrls: [],
    status: "found",
  };
}

function neuro(date: string, mentionRate: number | null, promptsChecked = 10): NeuroMetricDailyRow {
  return {
    id: `n-${date}`,
    projectId: "p1",
    setId: "s1",
    engine: "chatgpt",
    date,
    promptsChecked,
    mentionRate,
    citationRate: null,
    avgSourcePosition: null,
    sov: null,
    sovTracked: null,
    geoRank: null,
    baseSize: 10,
    breakdown: {},
    trackedSetHash: null,
  };
}

function traffic(date: string, sessions: number): TrafficDailyRow {
  return { date, source: "metrika", channel: "all", sessions, users: sessions, goals: {} };
}

describe("date helpers", () => {
  it("валидирует и сдвигает дни", () => {
    expect(isDay("2026-12-10")).toBe(true);
    expect(isDay("2026-13-01")).toBe(false);
    expect(isDay("10.12.2026")).toBe(false);
    expect(shiftDay("2026-12-10", -5)).toBe("2026-12-05");
    expect(shiftDay("2026-12-10", 14)).toBe("2026-12-24");
    expect(todayKey(NOW)).toBe("2026-12-18");
  });
});

describe("buildActionImpact", () => {
  const data = {
    positions: [
      position("2026-12-05", 10),
      position("2026-12-06", 8),
      position("2026-12-11", null),
      position("2026-12-12", 5),
    ],
    neuro: [
      neuro("2026-12-06", 0.2, 10),
      neuro("2026-12-13", 0.4, 30),
    ],
    traffic: [traffic("2026-12-06", 100), traffic("2026-12-13", 50)],
  };

  it("считает окна до/после, дельты и статус", () => {
    const report = buildActionImpact(
      "p1",
      [{ id: "a1", date: "2026-12-10", kind: "release", title: "Релиз" }],
      data,
      { periodDays: 30, windowDays: 5, now: () => NOW },
    );
    expect(report.actions).toBe(1);
    expect(report.withData).toBe(1);
    const row = report.rows[0]!;
    expect(row.before).toMatchObject({
      from: "2026-12-05",
      to: "2026-12-10",
      positionAvg: 9,
      positionSamples: 2,
      mentionRate: 0.2,
      sessions: 100,
      trafficDays: 1,
    });
    expect(row.after).toMatchObject({
      from: "2026-12-10",
      to: "2026-12-15",
      positionAvg: 5,
      positionSamples: 1,
      mentionRate: 0.4,
      sessions: 50,
      trafficDays: 1,
    });
    expect(row.delta).toEqual({ positionAvg: -4, mentionRate: 0.2, sessions: -50 });
    expect(row.status).toBe("ok");
    expect(row.notes).toEqual([]);
  });

  it("без данных в окнах — insufficient_data с заметками, а не нули", () => {
    const report = buildActionImpact(
      "p1",
      [{ id: "a1", date: "2026-12-10", kind: "edit", title: "Правка" }],
      { positions: [], neuro: [], traffic: [] },
      { periodDays: 30, windowDays: 5, now: () => NOW },
    );
    const row = report.rows[0]!;
    expect(row.before.positionAvg).toBeNull();
    expect(row.after.mentionRate).toBeNull();
    expect(row.delta).toEqual({ positionAvg: null, mentionRate: null, sessions: null });
    expect(row.status).toBe("insufficient_data");
    expect(row.notes.join(" ")).toContain("нет позиций до действия");
    expect(row.notes.join(" ")).toContain("нет данных трафика после действия");
  });

  it("сортирует свежие действия первыми, фильтрует битые даты и применяет лимит", () => {
    const actions = [
      { id: "old", date: "2026-11-01", kind: "edit", title: "Старое" },
      { id: "new", date: "2026-12-01", kind: "release", title: "Новое" },
      { id: "bad", date: "вчера", kind: "edit", title: "Битое" },
    ];
    const report = buildActionImpact("p1", actions, data, {
      periodDays: 90,
      windowDays: 5,
      limit: 1,
      now: () => NOW,
    });
    expect(report.rows.map((row) => row.actionId)).toEqual(["new"]);
    expect(report.notes.join(" ")).toContain("показаны последние 1 действий из 3");
  });

  it("пустой список действий даёт заметку про таймлайн", () => {
    const report = buildActionImpact("p1", [], data, {
      periodDays: 90,
      windowDays: 14,
      now: () => NOW,
    });
    expect(report.actions).toBe(0);
    expect(report.notes.join(" ")).toContain("нет аннотаций проекта");
    expect(report.notes.join(" ")).toContain("не доказывает причинность");
  });

  it("CSV содержит заголовок и пустые значения для «н/д»", () => {
    const report = buildActionImpact(
      "p1",
      [{ id: "a1", date: "2026-12-10", kind: "release", title: "Релиз, основной" }],
      { positions: [], neuro: [], traffic: [] },
      { periodDays: 30, windowDays: 5, now: () => NOW },
    );
    const csv = buildActionImpactCsv(report);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("action_date,kind,title,before_position_avg,after_position_avg,position_delta,before_mention_rate,after_mention_rate,mention_delta,before_sessions,after_sessions,sessions_delta,status");
    expect(lines[1]).toContain('"Релиз, основной"');
    // Пустые «н/д»-поля, нулевые сессии и статус в конце строки.
    expect(lines[1]!.endsWith(",0,0,,insufficient_data")).toBe(true);
  });
});
