import type { NeuroMetricDailyRow, PositionSnapshotRow, TrafficDailyRow } from "@seo/db";

/**
 * «Действие → результат»: для каждой аннотации проекта (релиз, правка,
 * кампания) сравнивает метрики в окне до и после неё.
 *
 * Это наблюдательная динамика, а не доказательство причинности: отчёт честно
 * показывает недостаток данных («н/д») вместо нуля и пишет об ограничениях.
 */

export const ACTION_IMPACT_LIMITS = {
  defaultPeriodDays: 90,
  defaultWindowDays: 14,
  defaultLimit: 20,
  maxEvents: 200,
} as const;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(value: unknown): value is string {
  return typeof value === "string" && DAY_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function todayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Полуинтервал [from, to). */
function inWindow(day: string, from: string, to: string): boolean {
  return day >= from && day < to;
}

export interface ActionImpactAction {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  kind: string;
  title: string;
}

export interface ImpactWindowMetrics {
  from: string;
  to: string;
  positionAvg: number | null;
  positionSamples: number;
  mentionRate: number | null;
  mentionSamples: number;
  sessions: number;
  trafficDays: number;
}

export interface ActionImpactRow {
  actionId: string;
  date: string;
  kind: string;
  title: string;
  before: ImpactWindowMetrics;
  after: ImpactWindowMetrics;
  delta: {
    positionAvg: number | null;
    mentionRate: number | null;
    sessions: number | null;
  };
  status: "ok" | "insufficient_data";
  notes: string[];
}

export interface ActionImpactReport {
  checkedAt: string;
  projectId: string;
  periodDays: number;
  windowDays: number;
  actions: number;
  withData: number;
  rows: ActionImpactRow[];
  notes: string[];
}

export interface ActionImpactInput {
  periodDays: number;
  windowDays: number;
  limit?: number;
  now?: () => Date;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function deltaOf(after: number | null, before: number | null): number | null {
  if (after === null || before === null) return null;
  return round(after - before);
}

function windowMetrics(
  from: string,
  to: string,
  data: {
    positions: readonly PositionSnapshotRow[];
    neuro: readonly NeuroMetricDailyRow[];
    traffic: readonly TrafficDailyRow[];
  },
): ImpactWindowMetrics {
  let positionSum = 0;
  let positionSamples = 0;
  for (const row of data.positions) {
    if (!inWindow(row.date, from, to)) continue;
    if (row.organicPosition === null) continue;
    positionSum += row.organicPosition;
    positionSamples += 1;
  }

  let mentionSum = 0;
  let mentionWeight = 0;
  let mentionSamples = 0;
  for (const row of data.neuro) {
    if (!inWindow(row.date, from, to)) continue;
    if (row.mentionRate === null) continue;
    const weight = Math.max(1, row.promptsChecked ?? 1);
    mentionSum += row.mentionRate * weight;
    mentionWeight += weight;
    mentionSamples += 1;
  }

  let sessions = 0;
  const days = new Set<string>();
  for (const row of data.traffic) {
    if (!inWindow(row.date, from, to)) continue;
    sessions += row.sessions;
    days.add(row.date);
  }

  return {
    from,
    to,
    positionAvg: positionSamples === 0 ? null : round(positionSum / positionSamples),
    positionSamples,
    mentionRate: mentionWeight === 0 ? null : round(mentionSum / mentionWeight, 4),
    mentionSamples,
    sessions,
    trafficDays: days.size,
  };
}

export function buildActionImpact(
  projectId: string,
  actions: readonly ActionImpactAction[],
  data: {
    positions: readonly PositionSnapshotRow[];
    neuro: readonly NeuroMetricDailyRow[];
    traffic: readonly TrafficDailyRow[];
  },
  input: ActionImpactInput,
): ActionImpactReport {
  const now = input.now?.() ?? new Date();
  const windowDays = input.windowDays;
  const limit = input.limit ?? ACTION_IMPACT_LIMITS.defaultLimit;

  const dated = actions
    .filter((action) => isDay(action.date))
    .sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id))
    .slice(0, limit);

  const rows: ActionImpactRow[] = dated.map((action) => {
    const beforeFrom = shiftDay(action.date, -windowDays);
    const afterTo = shiftDay(action.date, windowDays);
    const before = windowMetrics(beforeFrom, action.date, data);
    const after = windowMetrics(action.date, afterTo, data);
    const delta = {
      positionAvg: deltaOf(after.positionAvg, before.positionAvg),
      mentionRate: deltaOf(after.mentionRate, before.mentionRate),
      // Нулевые сессии без дней трафика — это «нет данных», а не падение до нуля.
      sessions:
        before.trafficDays > 0 && after.trafficDays > 0
          ? deltaOf(after.sessions, before.sessions)
          : null,
    };
    const notes: string[] = [];
    if (before.positionSamples === 0) notes.push(`нет позиций до действия (окно ${windowDays} дн.)`);
    if (after.positionSamples === 0) notes.push(`нет позиций после действия (окно ${windowDays} дн.)`);
    if (before.mentionSamples === 0) notes.push("нет нейро-метрик до действия");
    if (after.mentionSamples === 0) notes.push("нет нейро-метрик после действия");
    if (before.trafficDays === 0) notes.push("нет данных трафика до действия");
    if (after.trafficDays === 0) notes.push("нет данных трафика после действия");
    return {
      actionId: action.id,
      date: action.date,
      kind: action.kind,
      title: action.title,
      before,
      after,
      delta,
      status:
        delta.positionAvg !== null || delta.mentionRate !== null || delta.sessions !== null
          ? "ok"
          : "insufficient_data",
      notes,
    };
  });

  const withData = rows.filter((row) => row.status === "ok").length;
  const notes: string[] = [
    "сравнение «до/после» показывает динамику, но не доказывает причинность",
    `окна по ${windowDays} дн. до и после даты действия; у соседних действий окна могут перекрываться`,
    "позиции усреднены по срезам, нейро-метрика взвешена числом проверок, трафик суммирован по дням",
  ];
  if (rows.length === 0) {
    notes.push("за период нет аннотаций проекта — добавьте событие на таймлайн (правка, релиз, кампания)");
  } else if (dated.length < actions.length) {
    notes.push(`показаны последние ${dated.length} действий из ${actions.length} (лимит ${limit})`);
  }

  return {
    checkedAt: now.toISOString(),
    projectId,
    periodDays: input.periodDays,
    windowDays,
    actions: dated.length,
    withData,
    rows,
    notes,
  };
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function buildActionImpactCsv(report: ActionImpactReport): string {
  const header = [
    "action_date",
    "kind",
    "title",
    "before_position_avg",
    "after_position_avg",
    "position_delta",
    "before_mention_rate",
    "after_mention_rate",
    "mention_delta",
    "before_sessions",
    "after_sessions",
    "sessions_delta",
    "status",
  ];
  const text = (value: number | null): string => (value === null ? "" : String(value));
  const rows = report.rows.map((row) => [
    row.date,
    row.kind,
    row.title,
    text(row.before.positionAvg),
    text(row.after.positionAvg),
    text(row.delta.positionAvg),
    text(row.before.mentionRate),
    text(row.after.mentionRate),
    text(row.delta.mentionRate),
    String(row.before.sessions),
    String(row.after.sessions),
    text(row.delta.sessions),
    row.status,
  ]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}
