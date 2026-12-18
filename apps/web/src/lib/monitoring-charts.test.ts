import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listNeuroMetricsDaily: vi.fn(),
  listTrafficDaily: vi.fn(),
  listWebmasterDaily: vi.fn(),
  listPositionSnapshots: vi.fn(),
  listProjectScoreHistory: vi.fn(),
  listProjectEvents: vi.fn(),
  withEventMarkers: vi.fn(),
}));

vi.mock("@seo/db", () => mocks);

import { loadMonitoringCharts } from "./monitoring-charts";

const db = {} as never;
const PROJECT = "project-1";

function neuroRow(overrides: Record<string, unknown>) {
  return {
    id: "m1",
    projectId: PROJECT,
    setId: "set-1",
    engine: "yandex",
    date: "2026-01-10",
    promptsChecked: 10,
    mentionRate: 0.5,
    citationRate: 0.2,
    breakdown: {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listTrafficDaily.mockResolvedValue([]);
  mocks.listWebmasterDaily.mockResolvedValue([]);
  mocks.listPositionSnapshots.mockResolvedValue([]);
  mocks.listProjectScoreHistory.mockResolvedValue([]);
  mocks.listProjectEvents.mockResolvedValue([]);
});

describe("loadMonitoringCharts", () => {
  it("строит нейро-панели: проценты по движкам, тональность в −1..1", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([
      neuroRow({ date: "2026-01-10", engine: "yandex", mentionRate: 0.5, citationRate: 0.2,
        breakdown: { sentiment: { avgScore: 0.4 } } }),
      neuroRow({ date: "2026-01-11", engine: "yandex", mentionRate: 1.0, citationRate: 0.0,
        breakdown: { sentiment: { avgScore: -0.5 } } }),
      neuroRow({ date: "2026-01-10", engine: "chatgpt", mentionRate: 0.25, citationRate: 0.1 }),
    ]);

    const panels = await loadMonitoringCharts(db, PROJECT);
    const mention = panels.find((p) => p.key === "neuro_mention");
    const sentiment = panels.find((p) => p.key === "neuro_sentiment");

    expect(mention?.series.map((s) => s.label)).toEqual(["Яндекс", "ChatGPT"]);
    expect(mention?.data).toEqual([
      { date: "2026-01-10", yandex: 50, chatgpt: 25 },
      { date: "2026-01-11", yandex: 100, chatgpt: null },
    ]);
    expect(sentiment?.domain).toEqual([-1, 1]);
    expect(sentiment?.data[0]).toMatchObject({ yandex: 0.4 });
  });

  it("сворачивает хвост движков в «Прочие» при >5 движках", async () => {
    const engines = ["yandex", "chatgpt", "deepseek", "qwen", "gigachat", "gemini", "claude"];
    mocks.listNeuroMetricsDaily.mockResolvedValue(
      engines.map((engine, i) =>
        neuroRow({ engine, promptsChecked: 100 - i, mentionRate: 0.1, date: "2026-01-10" }),
      ),
    );
    const panels = await loadMonitoringCharts(db, PROJECT);
    const mention = panels.find((p) => p.key === "neuro_mention");
    const labels = mention?.series.map((s) => s.label) ?? [];
    expect(labels).toHaveLength(6);
    expect(labels.at(-1)).toBe("Прочие");
    expect(mention?.data[0]).toMatchObject({ other: 10 });
  });

  it("суммирует визиты/посетителей Метрики по дням и тянет avgPosition Вебмастера", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([]);
    mocks.listTrafficDaily.mockResolvedValue([
      { date: "2026-01-10", source: "metrika", channel: "organic", sessions: 10, users: 8, goals: {} },
      { date: "2026-01-10", source: "metrika", channel: "direct", sessions: 5, users: 5, goals: {} },
      { date: "2026-01-11", source: "metrika", channel: "organic", sessions: 7, users: 6, goals: {} },
    ]);
    mocks.listWebmasterDaily.mockResolvedValue([
      { date: "2026-01-10", impressions: 100, clicks: 4, avgPosition: 12.5 },
      { date: "2026-01-11", impressions: 120, clicks: 6, avgPosition: null },
    ]);

    const panels = await loadMonitoringCharts(db, PROJECT);
    const traffic = panels.find((p) => p.key === "traffic");
    const webmaster = panels.find((p) => p.key === "webmaster");

    expect(traffic?.data).toEqual([
      { date: "2026-01-10", sessions: 15, users: 13 },
      { date: "2026-01-11", sessions: 7, users: 6 },
    ]);
    expect(webmaster?.series.find((s) => s.key === "avgPosition")?.yAxis).toBe("right");
    expect(webmaster?.data[0]).toMatchObject({ clicks: 4, impressions: 100, avgPosition: 12.5 });
  });

  it("позиции: одна лучшая позиция на ключ в день, доля ТОП-10", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([]);
    const snap = (keywordId: string, date: string, pos: number | null, extra = {}) => ({
      keywordId, phrase: "x", date, engine: "yandex", region: "213", device: "desktop",
      organicPosition: pos, rankingUrl: null, ourUrls: [], status: "ok", ...extra,
    });
    mocks.listPositionSnapshots.mockResolvedValue([
      snap("k1", "2026-01-10", 5),
      snap("k1", "2026-01-10", 20, { device: "mobile" }), // дубль — берём лучшую (5)
      snap("k2", "2026-01-10", 15),
      snap("k1", "2026-01-11", 8),
      snap("k2", "2026-01-11", null), // без позиции — не считается
    ]);

    const panels = await loadMonitoringCharts(db, PROJECT);
    const positions = panels.find((p) => p.key === "positions");
    expect(positions?.data).toEqual([
      { date: "2026-01-10", top10: 50, avgPosition: 10 },
      { date: "2026-01-11", top10: 100, avgPosition: 8 },
    ]);
  });

  it("скоры: последнее значение вида на дату, виды с <2 точек отбрасываются", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([]);
    const at = (iso: string) => new Date(iso);
    mocks.listProjectScoreHistory.mockResolvedValue([
      // свежие сверху
      { finishedAt: at("2026-01-12T10:00:00Z"), kind: "seo", scope: "site", url: null, value: 70 },
      { finishedAt: at("2026-01-12T09:00:00Z"), kind: "seo", scope: "site", url: null, value: 65 },
      { finishedAt: at("2026-01-05T10:00:00Z"), kind: "seo", scope: "site", url: null, value: 60 },
      { finishedAt: at("2026-01-12T10:00:00Z"), kind: "geo", scope: "site", url: null, value: 40 },
    ]);

    const panels = await loadMonitoringCharts(db, PROJECT);
    const scores = panels.find((p) => p.key === "scores");
    expect(scores?.series.map((s) => s.key)).toEqual(["seo"]);
    expect(scores?.data).toEqual([
      { date: "2026-01-05", seo: 60 },
      { date: "2026-01-12", seo: 70 },
    ]);
  });

  it("без данных возвращает пустой список", async () => {
    const panels = await loadMonitoringCharts(db, PROJECT);
    expect(panels).toEqual([]);
  });

  it("ставит метки событий проекта на панели в их диапазоне дат", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([
      neuroRow({ date: "2026-01-10", engine: "yandex", mentionRate: 0.5 }),
      neuroRow({ date: "2026-01-20", engine: "yandex", mentionRate: 0.6 }),
    ]);
    mocks.listProjectEvents.mockResolvedValue([
      { id: "e1", date: "2026-01-15", title: "Релиз каталога", kind: "release", description: null, urlGroupId: null },
      { id: "e2", date: "2026-02-01", title: "Вне диапазона", kind: "campaign", description: null, urlGroupId: null },
    ]);
    const panels = await loadMonitoringCharts(db, PROJECT);
    const mention = panels.find((p) => p.key === "neuro_mention");
    expect(mention?.markers).toEqual([{ x: "2026-01-15", label: "Релиз каталога" }]);
    expect(mocks.listProjectEvents).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      projectId: PROJECT,
    }));
  });

  it("передаёт фильтры периода/движка/набора в нейро-запрос и графики", async () => {
    mocks.listNeuroMetricsDaily.mockResolvedValue([]);
    await loadMonitoringCharts(db, PROJECT, { periodDays: 30, engine: "chatgpt", setId: "set-1" });
    expect(mocks.listNeuroMetricsDaily).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      projectId: PROJECT,
      engines: ["chatgpt"],
      setId: "set-1",
    }));
    expect(mocks.listPositionSnapshots).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      windowDays: 30,
    }));
  });
});
