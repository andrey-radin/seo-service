import {
  listNeuroMetricsDaily,
  listPositionSnapshots,
  listProjectEvents,
  listProjectScoreHistory,
  listTrafficDaily,
  listWebmasterDaily,
  type Database,
} from "@seo/db";
import { engineLabel } from "./engine-labels";

/**
 * Агрегация данных для графиков мониторинга (серверная сторона):
 * нейро-метрики, трафик Метрики, Вебмастер, позиции и история скоров.
 * Возвращает сериализуемые панели — их рисует клиентский MonitoringCharts.
 */

export interface ChartPanel {
  key: string;
  title: string;
  description?: string;
  data: Record<string, unknown>[];
  series: Array<{
    key: string;
    label: string;
    yAxis?: "left" | "right";
    dashed?: boolean;
  }>;
  format?: "percent" | "number" | "compact" | "decimal";
  rightFormat?: "percent" | "number" | "compact" | "decimal";
  domain?: [number, number];
  type?: "area" | "line";
  /** Аннотации проекта на датах панели. */
  markers?: Array<{ x: string; label: string }>;
  /** Соединять ли пропуски линией (для нейро — нет: пропуск означает отсутствие проверок). */
  connectNulls?: boolean;
}

export interface MonitoringChartFilters {
  periodDays?: number;
  engine?: string | null;
  setId?: string | null;
}

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export const CHART_PERIOD_OPTIONS = [7, 30, 90, 180] as const;

export function clampChartPeriod(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return 90;
  return Math.min(180, Math.max(7, Math.trunc(numeric)));
}

/** События проекта как метки ближайших панелей (только в диапазоне дат панели). */
export function withEventMarkers(
  panels: ChartPanel[],
  events: ReadonlyArray<{ date: string; title: string }>,
  maxMarkers = 12,
): ChartPanel[] {
  return panels.map((panel) => {
    const dates = panel.data
      .map((row) => row.date)
      .filter((value): value is string => typeof value === "string")
      .sort();
    if (dates.length === 0) return panel;
    const min = dates[0]!;
    const max = dates[dates.length - 1]!;
    const markers = events
      .filter((event) => event.date >= min && event.date <= max)
      .slice(0, maxMarkers)
      .map((event) => ({ x: event.date, label: event.title.slice(0, 28) }));
    return markers.length > 0 ? { ...panel, markers } : panel;
  });
}

const SCORE_KIND_LABELS: Record<string, string> = {
  seo: "SEO",
  geo: "GEO",
  aeo: "AEO",
  a11y: "Доступность",
  perf: "Скорость",
  text: "Тексты",
  optimization: "Оптимизация",
  neuro: "Нейро",
};

const NEURO_TOP_ENGINES = 5;

function pct(value: number | null | undefined): number | null {
  return value == null ? null : Math.round(value * 1000) / 10;
}

interface NeuroBucket {
  mentionSum: number;
  mentionCount: number;
  citationSum: number;
  citationCount: number;
  sentimentSum: number;
  sentimentCount: number;
}

function neuroValue(breakdown: Record<string, unknown>): number | null {
  const sentiment = breakdown?.sentiment as { avgScore?: number | null } | undefined;
  return typeof sentiment?.avgScore === "number" ? sentiment.avgScore : null;
}

function neuroScope(
  projectId: string,
  filters: MonitoringChartFilters,
): { projectId: string; engines?: string[]; setId?: string } {
  const engine = filters.engine?.trim();
  const setId = filters.setId?.trim();
  return {
    projectId,
    ...(engine ? { engines: [engine] } : {}),
    ...(setId ? { setId } : {}),
  };
}

async function buildNeuroPanels(
  db: Database,
  projectId: string,
  filters: MonitoringChartFilters,
): Promise<ChartPanel[]> {
  const periodDays = clampChartPeriod(filters.periodDays);
  const since = isoDay(new Date(Date.now() - periodDays * DAY_MS));
  const rows = await listNeuroMetricsDaily(db, {
    ...neuroScope(projectId, filters),
    since,
    limit: 10_000,
  });
  if (rows.length === 0) return [];

  // Топ-5 движков по числу проверенных промптов, остальные — в «Прочие».
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.engine, (totals.get(row.engine) ?? 0) + (row.promptsChecked ?? 0));
  }
  const top = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, NEURO_TOP_ENGINES)
    .map(([engine]) => engine);
  const bucketOf = (engine: string) => (top.includes(engine) ? engine : "other");
  const engineKeys = [...top, ...(totals.size > top.length ? ["other"] : [])];

  // (bucket, date) → агрегаты; несколько наборов одного движка за день усредняем.
  const cells = new Map<string, NeuroBucket>();
  const dates = new Set<string>();
  for (const row of rows) {
    const bucket = bucketOf(row.engine);
    const key = `${bucket}|${row.date}`;
    const cell = cells.get(key) ?? {
      mentionSum: 0, mentionCount: 0,
      citationSum: 0, citationCount: 0,
      sentimentSum: 0, sentimentCount: 0,
    };
    if (row.mentionRate != null) { cell.mentionSum += row.mentionRate; cell.mentionCount += 1; }
    if (row.citationRate != null) { cell.citationSum += row.citationRate; cell.citationCount += 1; }
    const sentiment = neuroValue(row.breakdown ?? {});
    if (sentiment != null) { cell.sentimentSum += sentiment; cell.sentimentCount += 1; }
    cells.set(key, cell);
    dates.add(row.date);
  }
  const sortedDates = [...dates].sort();

  function seriesFor(metric: "mention" | "citation" | "sentiment"): ChartPanel {
    const data = sortedDates.map((date) => {
      const point: Record<string, unknown> = { date };
      for (const bucket of engineKeys) {
        const cell = cells.get(`${bucket}|${date}`);
        const value =
          metric === "mention"
            ? cell?.mentionCount ? cell.mentionSum / cell.mentionCount : null
            : metric === "citation"
              ? cell?.citationCount ? cell.citationSum / cell.citationCount : null
              : cell?.sentimentCount ? cell.sentimentSum / cell.sentimentCount : null;
        point[bucket] = metric === "sentiment" ? (value == null ? null : Math.round(value * 100) / 100) : pct(value);
      }
      return point;
    });
    const series = engineKeys.map((bucket) => ({
      key: bucket,
      label: bucket === "other" ? "Прочие" : engineLabel(bucket),
    }));
    return {
      key: `neuro_${metric}`,
      title:
        metric === "mention"
          ? "Упоминания бренда в ИИ-ответах"
          : metric === "citation"
            ? "Цитирование сайта в ИИ-ответах"
            : "Тональность упоминаний (−1…+1)",
      description: `По данным проверок neuro_check/neuro_monitoring за последние ${periodDays} дней.`,
      data,
      series,
      ...(metric === "sentiment" ? { format: "decimal" as const, domain: [-1, 1] as [number, number] } : { format: "percent" as const }),
      type: "line",
      // Пропуск дня = не было проверок: линия не должна их «дорисовывать».
      connectNulls: false,
    };
  }

  return [seriesFor("mention"), seriesFor("citation"), seriesFor("sentiment")];
}

async function buildTrafficPanel(
  db: Database,
  projectId: string,
  periodDays: number,
): Promise<ChartPanel[]> {
  const to = isoDay(new Date());
  const from = isoDay(new Date(Date.now() - periodDays * DAY_MS));
  const [metrika, webmaster] = await Promise.all([
    listTrafficDaily(db, projectId, { from, to, source: "metrika" }),
    listWebmasterDaily(db, projectId, { from, to }),
  ]);

  const panels: ChartPanel[] = [];

  if (metrika.length > 0) {
    const byDate = new Map<string, { sessions: number; users: number }>();
    for (const row of metrika) {
      const cell = byDate.get(row.date) ?? { sessions: 0, users: 0 };
      cell.sessions += row.sessions;
      cell.users += row.users;
      byDate.set(row.date, cell);
    }
    const dates = [...byDate.keys()].sort();
    panels.push({
      key: "traffic",
      title: "Трафик сайта (Метрика)",
      description: `Визиты и посетители по дням за последние ${periodDays} дней.`,
      data: dates.map((date) => ({ date, sessions: byDate.get(date)!.sessions, users: byDate.get(date)!.users })),
      series: [
        { key: "sessions", label: "Визиты" },
        { key: "users", label: "Посетители" },
      ],
      format: "compact",
      type: "area",
    });
  }

  if (webmaster.length > 0) {
    panels.push({
      key: "webmaster",
      title: "Поиск: показы и клики (Вебмастер)",
      description: "Данные Яндекс.Вебмастера; средняя позиция — по правой оси.",
      data: webmaster.map((row) => ({
        date: row.date,
        clicks: row.clicks,
        impressions: row.impressions,
        avgPosition: row.avgPosition,
      })),
      series: [
        { key: "clicks", label: "Клики" },
        { key: "impressions", label: "Показы", dashed: true },
        { key: "avgPosition", label: "Ср. позиция", yAxis: "right" },
      ],
      format: "compact",
      rightFormat: "decimal",
      type: "area",
    });
  }

  return panels;
}

async function buildPositionsPanel(
  db: Database,
  projectId: string,
  periodDays: number,
): Promise<ChartPanel[]> {
  const rows = await listPositionSnapshots(db, { projectId, windowDays: periodDays });
  if (rows.length === 0) return [];

  // Один срез на (keywordId, date): берём лучшую позицию среди
  // регионов/устройств/движков, чтобы не дублировать ключевые слова.
  const best = new Map<string, { date: string; pos: number | null }>();
  for (const row of rows) {
    const key = `${row.keywordId}|${row.date}`;
    const prev = best.get(key);
    if (!prev || (row.organicPosition != null && (prev.pos == null || row.organicPosition < prev.pos))) {
      best.set(key, { date: row.date, pos: row.organicPosition });
    }
  }
  const byDate = new Map<string, { posSum: number; posCount: number; top10: number }>();
  for (const { date, pos } of best.values()) {
    if (pos == null) continue;
    const cell = byDate.get(date) ?? { posSum: 0, posCount: 0, top10: 0 };
    cell.posSum += pos;
    cell.posCount += 1;
    if (pos <= 10) cell.top10 += 1;
    byDate.set(date, cell);
  }
  const dates = [...byDate.keys()].sort();
  if (dates.length < 2) return [];

  return [
    {
      key: "positions",
      title: "Позиции в поиске",
      description: "Доля ключевых слов в ТОП-10 и средняя позиция по дням.",
      data: dates.map((date) => {
        const cell = byDate.get(date)!;
        return {
          date,
          top10: Math.round((cell.top10 / cell.posCount) * 1000) / 10,
          avgPosition: Math.round((cell.posSum / cell.posCount) * 10) / 10,
        };
      }),
      series: [
        { key: "top10", label: "В ТОП-10, %" },
        { key: "avgPosition", label: "Средняя позиция", yAxis: "right" },
      ],
      format: "percent",
      rightFormat: "decimal",
      type: "line",
    },
  ];
}

async function buildScoresPanel(db: Database, projectId: string): Promise<ChartPanel[]> {
  const rows = await listProjectScoreHistory(db, projectId, 300);
  if (rows.length === 0) return [];

  // Свежие сверху → берём последнее значение каждого вида на дату.
  const latest = new Map<string, { date: string; value: number }>();
  for (const row of rows) {
    if (!row.finishedAt) continue;
    const date = row.finishedAt.toISOString().slice(0, 10);
    const key = `${row.kind}|${date}`;
    if (!latest.has(key)) latest.set(key, { date, value: row.value });
  }
  const kinds = new Map<string, Map<string, number>>();
  for (const [key, point] of latest) {
    const sep = key.indexOf("|");
    const kind = key.slice(0, sep);
    const date = key.slice(sep + 1);
    const cells = kinds.get(kind) ?? new Map<string, number>();
    cells.set(date, point.value);
    kinds.set(kind, cells);
  }
  const usable = [...kinds.entries()].filter(([, cells]) => cells.size >= 2);
  if (usable.length === 0) return [];

  const allDates = [...new Set([...latest.values()].map((p) => p.date))].sort();
  return [
    {
      key: "scores",
      title: "Оценки по прогонам",
      description: "Скоры сайта из завершённых проверок (scope «сайт»).",
      data: allDates.map((date) => {
        const point: Record<string, unknown> = { date };
        for (const [kind, cells] of usable) point[kind] = cells.get(date) ?? null;
        return point;
      }),
      series: usable.map(([kind]) => ({
        key: kind,
        label: SCORE_KIND_LABELS[kind] ?? kind,
      })),
      format: "number",
      type: "line",
    },
  ];
}

/** Все панели графиков для страницы мониторинга проекта. */
export async function loadMonitoringCharts(
  db: Database,
  projectId: string,
  filters: MonitoringChartFilters = {},
): Promise<ChartPanel[]> {
  const periodDays = clampChartPeriod(filters.periodDays);
  const since = isoDay(new Date(Date.now() - periodDays * DAY_MS));
  const [neuro, traffic, positions, scores, events] = await Promise.all([
    buildNeuroPanels(db, projectId, filters),
    buildTrafficPanel(db, projectId, periodDays),
    buildPositionsPanel(db, projectId, periodDays),
    buildScoresPanel(db, projectId),
    listProjectEvents(db, { projectId, since, limit: 100 }),
  ]);
  return withEventMarkers(
    [...neuro, ...traffic, ...positions, ...scores],
    events.map((event) => ({ date: event.date, title: event.title })),
  );
}
