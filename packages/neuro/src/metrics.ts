import type { NeuroCheckStatus, NeuroEngine } from "./types";
import { wilsonInterval, type ConfidenceInterval } from "./stats";

/**
 * §13.5: метрики считаются по своей базе проверок и всегда с пометкой
 * «по нашим проверкам, N». Нет данных → `null` («н/д»), не 0 и не симуляция.
 */

export interface SpotCheckRow {
  engine: NeuroEngine;
  status: NeuroCheckStatus;
  brandMentioned: boolean;
  siteCited: boolean;
  siteSourcePosition: number | null;
}

export interface SpotEngineSummary {
  engine: NeuroEngine;
  /** Все проверки движка, включая неуспешные. */
  checked: number;
  /** Проверки со статусом `ok` — только они входят в метрики. */
  ok: number;
  mentionRate: number | null;
  citationRate: number | null;
  avgSourcePosition: number | null;
  /** Интервал Уилсона 95% для доли упоминаний (`null` при ok=0). */
  mentionRateCi: ConfidenceInterval | null;
  /** Интервал Уилсона 95% для доли цитирований (`null` при ok=0). */
  citationRateCi: ConfidenceInterval | null;
}

export interface SpotSummary {
  /** Сколько проверок всего (все движки). */
  checked: number;
  ok: number;
  mentionRate: number | null;
  citationRate: number | null;
  avgSourcePosition: number | null;
  mentionRateCi: ConfidenceInterval | null;
  citationRateCi: ConfidenceInterval | null;
  perEngine: SpotEngineSummary[];
  notes: string[];
}

function ratio(part: number, total: number): number | null {
  return total === 0 ? null : Math.round((part / total) * 10_000) / 10_000;
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return Math.round((sum / values.length) * 100) / 100;
}

function summarizeRows(rows: readonly SpotCheckRow[]): Omit<SpotEngineSummary, "engine"> {
  const okRows = rows.filter((row) => row.status === "ok");
  const cited = okRows.filter((row) => row.siteCited);
  const positions = cited
    .map((row) => row.siteSourcePosition)
    .filter((value): value is number => typeof value === "number" && value > 0);
  const mentioned = okRows.filter((row) => row.brandMentioned).length;
  return {
    checked: rows.length,
    ok: okRows.length,
    mentionRate: ratio(mentioned, okRows.length),
    citationRate: ratio(cited.length, okRows.length),
    avgSourcePosition: average(positions),
    mentionRateCi: wilsonInterval(mentioned, okRows.length),
    citationRateCi: wilsonInterval(cited.length, okRows.length),
  };
}

export function summarizeSpot(rows: readonly SpotCheckRow[]): SpotSummary {
  const engines = [...new Set(rows.map((row) => row.engine))].sort();
  const perEngine = engines.map<SpotEngineSummary>((engine) => ({
    engine,
    ...summarizeRows(rows.filter((row) => row.engine === engine)),
  }));
  const overall = summarizeRows(rows);

  const notes: string[] = [
    "метрики по нашим выборочным проверкам, а не realtime всего рынка (§13.7)",
    "результат персонализирован сессией/регионом — сравнивать между разными сессиями нельзя",
  ];
  const failed = rows.filter((row) => row.status !== "ok");
  if (failed.length > 0) {
    const byStatus = new Map<NeuroCheckStatus, number>();
    for (const row of failed) byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
    notes.push(
      `не ok: ${[...byStatus.entries()].map(([status, count]) => `${status}=${count}`).join(", ")} — в знаменатель метрик не входят`,
    );
  }
  if (overall.ok === 0) {
    notes.push("ни одной успешной проверки — метрики «н/д», а не нули");
  }

  return { ...overall, perEngine, notes };
}
