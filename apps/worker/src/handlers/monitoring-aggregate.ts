import type {
  FilterCheckRow,
  NeuroMetricDailyRow,
  PositionSnapshotRow,
  TrafficDailyRow,
  WebmasterDailyRow,
} from "@seo/db";
import { buildQuickWins, type QuickWinsResult } from "@seo/core";
import { mskDate } from "@seo/db";
import { JobError } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T2-20 §12.4 «Мониторинг (сценарий)»: сервисный агрегат недельного среза.
 *
 * Шаги сценария (позиции, индексация, трафик, фильтры) пишут свои данные в БД
 * и манифест прогона; этот шаг собирает из них один снапшот
 * `manifest.monitoring`, а `report_render` рисует по нему XLSX/CSV/Markdown.
 *
 * Честность (§28.8): отсутствующий источник — это `null` и пометка в `notes`,
 * а не нулевой трафик и не «все позиции упали». Кредитов шаг не тратит.
 */

export const MONITORING_LIMITS = {
  periodDaysDefault: 28,
  maxDays: 365,
  maxRows: 5_000,
} as const;

export interface MonitoringHandlerOptions {
  now?: () => Date;
}

export interface MonitoringPositionLine {
  phrase: string;
  engine: string;
  region: string;
  device: string;
  date: string;
  position: number | null;
  previousDate: string | null;
  previousPosition: number | null;
  status: string;
  rankingUrl: string | null;
}

export interface MonitoringSnapshot {
  generatedAt: string;
  projectId: string;
  periodDays: number;
  from: string;
  to: string;
  positions: {
    total: number;
    found: number;
    improved: number;
    worsened: number;
    lines: MonitoringPositionLine[];
  };
  traffic: {
    days: number;
    sessions: number;
    users: number;
    bySource: Array<{ source: string; sessions: number; users: number }>;
    rows: Array<{
      date: string;
      source: string;
      channel: string;
      sessions: number;
      users: number;
    }>;
  };
  webmaster: {
    days: number;
    impressions: number;
    clicks: number;
    ctr: number | null;
    rows: Array<{
      date: string;
      impressions: number;
      clicks: number;
    }>;
  };
  index: {
    source: string | null;
    urlCount: number;
    indexed: number;
    notIndexed: number;
    unknown: number;
    rows: Array<{
      url: string;
      source: string;
      status: string;
      approximate: boolean;
      error: string | null;
    }>;
  } | null;
  filters: {
    checks: number;
    verdicts: Array<{ verdict: string; count: number }>;
    entries: Array<{
      url: string | null;
      verdict: string;
      confidence: number;
      checkedAt: string;
      signals: string[];
    }>;
  };
  neuro: Array<{
    engine: string;
    date: string;
    promptsChecked: number;
    mentionRate: number | null;
    citationRate: number | null;
    geoRank: number | null;
  }>;
  sources: {
    serp: { queries: number; unavailable: number };
    trafficSync: { status: string | null; notes: string[] };
  };
  /** Ключи в зоне 11–30: дотянуть до ТОП-10 дешевле новых. */
  quickWins: QuickWinsResult;
  notes: string[];
}

const DAY_MS = 86_400_000;

function payloadString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadPeriodDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return MONITORING_LIMITS.periodDaysDefault;
  }
  return Math.max(1, Math.min(MONITORING_LIMITS.maxDays, Math.trunc(value)));
}

/** Последний срез по фразе и предыдущий (с другой датой) — для дельты. */
export function positionLines(rows: readonly PositionSnapshotRow[]): MonitoringPositionLine[] {
  const groups = new Map<string, PositionSnapshotRow[]>();
  for (const row of rows) {
    const key = `${row.keywordId}|${row.engine}|${row.region}|${row.device}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  const lines: MonitoringPositionLine[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((left, right) => left.date.localeCompare(right.date));
    const current = sorted[sorted.length - 1];
    if (!current) continue;
    const previous = [...sorted].reverse().find((row) => row.date < current.date) ?? null;
    lines.push({
      phrase: current.phrase,
      engine: current.engine,
      region: current.region,
      device: current.device,
      date: current.date,
      position: current.organicPosition,
      previousDate: previous?.date ?? null,
      previousPosition: previous?.organicPosition ?? null,
      status: current.status,
      rankingUrl: current.rankingUrl,
    });
  }
  return lines.sort(
    (left, right) =>
      left.phrase.localeCompare(right.phrase) || left.engine.localeCompare(right.engine),
  );
}

function latestPerEngine(rows: readonly NeuroMetricDailyRow[]): MonitoringSnapshot["neuro"] {
  const latest = new Map<string, NeuroMetricDailyRow>();
  for (const row of rows) {
    const current = latest.get(row.engine);
    if (current === undefined || row.date > current.date) latest.set(row.engine, row);
  }
  return [...latest.values()]
    .sort((left, right) => left.engine.localeCompare(right.engine))
    .map((row) => ({
      engine: row.engine,
      date: row.date,
      promptsChecked: row.promptsChecked,
      mentionRate: row.mentionRate,
      citationRate: row.citationRate,
      geoRank: row.geoRank,
    }));
}

function filterSummary(rows: readonly FilterCheckRow[]): MonitoringSnapshot["filters"] {
  const latest = new Map<string, FilterCheckRow>();
  for (const row of rows) {
    const key = row.url ?? "домен";
    if (!latest.has(key)) latest.set(key, row);
  }
  const verdicts = new Map<string, number>();
  for (const row of latest.values()) {
    verdicts.set(row.verdict, (verdicts.get(row.verdict) ?? 0) + 1);
  }
  return {
    checks: rows.length,
    verdicts: [...verdicts.entries()]
      .map(([verdict, count]) => ({ verdict, count }))
      .sort((left, right) => right.count - left.count || left.verdict.localeCompare(right.verdict)),
    entries: [...latest.values()].map((row) => ({
      url: row.url,
      verdict: row.verdict,
      confidence: row.confidence,
      checkedAt: row.checkedAt.toISOString(),
      signals: Object.keys(row.signals),
    })),
  };
}

function indexSnapshot(manifest: Record<string, unknown>): MonitoringSnapshot["index"] {
  const raw = manifest.indexCheck;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const rows = Array.isArray(record.rows) ? record.rows : [];
  const number = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  return {
    source: typeof record.source === "string" ? record.source : null,
    urlCount: number(record.urlCount),
    indexed: number(record.indexed),
    notIndexed: number(record.notIndexed),
    unknown: number(record.unknown),
    rows: rows
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      .map((row) => ({
        url: typeof row.url === "string" ? row.url : "",
        source: typeof row.source === "string" ? row.source : "",
        status: typeof row.status === "string" ? row.status : "unknown",
        approximate: row.approximate === true,
        error: typeof row.error === "string" ? row.error : null,
      })),
  };
}

function serpSnapshot(manifest: Record<string, unknown>): MonitoringSnapshot["sources"]["serp"] {
  const items = Array.isArray(manifest.serp) ? manifest.serp : [];
  const unavailable = items.filter(
    (item) =>
      Boolean(item) &&
      typeof item === "object" &&
      (item as Record<string, unknown>).status === "unavailable",
  ).length;
  return { queries: items.length, unavailable };
}

function trafficSyncSnapshot(
  manifest: Record<string, unknown>,
): MonitoringSnapshot["sources"]["trafficSync"] {
  const raw = manifest.trafficSync;
  if (!raw || typeof raw !== "object") return { status: null, notes: [] };
  const record = raw as Record<string, unknown>;
  return {
    status: typeof record.status === "string" ? record.status : null,
    notes: Array.isArray(record.notes)
      ? record.notes.filter((note): note is string => typeof note === "string")
      : [],
  };
}

function trafficSnapshot(rows: readonly TrafficDailyRow[]): MonitoringSnapshot["traffic"] {
  const bySource = new Map<string, { sessions: number; users: number }>();
  let sessions = 0;
  let users = 0;
  for (const row of rows) {
    const bucket = bySource.get(row.source) ?? { sessions: 0, users: 0 };
    bucket.sessions += row.sessions;
    bucket.users += row.users;
    bySource.set(row.source, bucket);
    sessions += row.sessions;
    users += row.users;
  }
  return {
    days: rows.length,
    sessions,
    users,
    bySource: [...bySource.entries()]
      .map(([source, bucket]) => ({ source, ...bucket }))
      .sort((left, right) => left.source.localeCompare(right.source)),
    rows: rows.map((row) => ({
      date: row.date,
      source: row.source,
      channel: row.channel,
      sessions: row.sessions,
      users: row.users,
    })),
  };
}

function webmasterSnapshot(rows: readonly WebmasterDailyRow[]): MonitoringSnapshot["webmaster"] {
  let impressions = 0;
  let clicks = 0;
  for (const row of rows) {
    impressions += row.impressions;
    clicks += row.clicks;
  }
  return {
    days: rows.length,
    impressions,
    clicks,
    ctr: impressions === 0 ? null : Math.round((clicks / impressions) * 10_000) / 10_000,
    rows: rows.map((row) => ({
      date: row.date,
      impressions: row.impressions,
      clicks: row.clicks,
    })),
  };
}

export function createMonitoringAggregateHandler(
  store: DomainStore,
  options: MonitoringHandlerOptions = {},
): JobHandler {
  return {
    id: "monitoring_aggregate",
    kinds: ["monitoring_aggregate"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const projectId = payloadString(ctx.job.payload.projectId);
      if (projectId === null) {
        throw new JobError("validation", "monitoring_aggregate: нужен payload.projectId");
      }

      const now = options.now ?? (() => new Date());
      const generated = now();
      const periodDays = payloadPeriodDays(ctx.job.payload.periodDays);
      const to = mskDate(generated);
      const from = mskDate(new Date(generated.getTime() - periodDays * DAY_MS));
      const sinceDate = new Date(generated.getTime() - periodDays * DAY_MS);

      const run = await ctx.queue.getRun(ctx.job.runId);
      const manifest = run?.manifest ?? {};

      const [trafficRows, webmasterRows, snapshots, filterRows, neuroRows] = await Promise.all([
        store.listTrafficDaily(projectId, { from, to }),
        store.listWebmasterDaily(projectId, { from, to }),
        store.listPositionSnapshots({ projectId, windowDays: periodDays, now: generated }),
        store.listFilterChecks(projectId, { since: sinceDate }),
        store.listNeuroMetricsDaily({ projectId, since: from, limit: MONITORING_LIMITS.maxRows }),
      ]);

      if (ctx.signal.aborted) {
        throw new JobError("cancelled", "monitoring_aggregate aborted");
      }

      const lines = positionLines(snapshots);
      const positions = {
        total: lines.length,
        found: lines.filter((line) => line.position !== null).length,
        improved: lines.filter(
          (line) =>
            line.position !== null &&
            line.previousPosition !== null &&
            line.previousPosition > line.position,
        ).length,
        worsened: lines.filter(
          (line) =>
            line.position !== null &&
            line.previousPosition !== null &&
            line.previousPosition < line.position,
        ).length,
        lines,
      };
      const traffic = trafficSnapshot(trafficRows);
      const webmaster = webmasterSnapshot(webmasterRows);
      const index = indexSnapshot(manifest);
      const filters = filterSummary(filterRows);
      const neuro = latestPerEngine(neuroRows);
      const serp = serpSnapshot(manifest);
      const trafficSync = trafficSyncSnapshot(manifest);
      const quickWins = buildQuickWins(snapshots, { windowDays: periodDays, now: generated });

      const notes: string[] = [];
      if (traffic.days === 0) {
        notes.push(
          "трафика в базе нет за период: Метрика/GSC не подключены — это «н/д», а не нулевой трафик",
        );
      }
      if (webmaster.days === 0) {
        notes.push("показов Вебмастера нет за период — источник не подключён или не синхронизирован");
      }
      if (positions.total === 0) {
        notes.push("позиций в базе нет: TopVisor/SERP-снимки не загружены за период");
      }
      if (serp.unavailable > 0) {
        notes.push(
          `SERP-источник недоступен для ${serp.unavailable} из ${serp.queries} фраз — позиции за прогон не обновились`,
        );
      }
      if (index === null) {
        notes.push("шаг индексации не дал данных в этом прогоне — раздел «Индексация» пуст");
      }
      if (filters.checks === 0) {
        notes.push("проверок фильтров за период нет — раздел «Фильтры» пуст");
      }
      if (neuro.length === 0) {
        notes.push("нейро-метрик за период нет — раздел «Нейро» пуст, это не нулевая видимость");
      }
      for (const note of trafficSync.notes) {
        if (!notes.includes(note)) notes.push(note);
      }

      const snapshot: MonitoringSnapshot = {
        generatedAt: generated.toISOString(),
        projectId,
        periodDays,
        from,
        to,
        positions,
        traffic,
        webmaster,
        index,
        filters,
        neuro,
        sources: { serp, trafficSync },
        quickWins,
        notes,
      };

      await store.updateRunManifest(ctx.job.runId, { monitoring: snapshot });

      ctx.log.info("monitoring_aggregate finished", {
        projectId,
        periodDays,
        positions: positions.total,
        trafficDays: traffic.days,
        webmasterDays: webmaster.days,
        filters: filters.checks,
        neuro: neuro.length,
      });

      return { completeness: 1 };
    },
  };
}
