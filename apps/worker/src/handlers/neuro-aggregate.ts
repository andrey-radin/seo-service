import {
  aggregateDaily,
  computeDynamics,
  computeGeoRank,
  type AggregateCheck,
  type DailyAggregateResult,
  type GeoRankResult,
  type MetricDelta,
  type NeuroDailyMetricRecord,
} from "@seo/neuro";
import {
  mskDate,
  type AiCheckRow,
  type NeuroMetricDailyRecord,
  type NeuroMetricDailyRow,
  type NeuroPromptSetRow,
} from "@seo/db";
import { JobError } from "@seo/shared";
import { emitRunNotification } from "./run-notify";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T2-19 §13.5–13.9 «Нейро-мониторинг и аналитика базы».
 *
 * Сервисный шаг: читает накопленную базу `ai_checks` за дату, считает метрики
 * по движкам и пишет `neuro_metrics_daily`. Живых сессий здесь нет — проверки
 * делает `neuro_check` (browser-lane), агрегат только пересчитывает базу.
 *
 * Честность (§13.5, §28.8): в знаменатель метрик входят только `ok`; пустая
 * база и нулевые проверки дают `null` («н/д»), а не 0. GEO Rank проектно-локален
 * и считается относительно максимума базы этого проекта за 180 дней (§13.9).
 */

export const NEURO_AGGREGATE_LIMITS = {
  /** Окно GEO Rank (§13.9). */
  geoWindowDays: 180,
  /** Сколько проверок за дату читать (защита от гигантских дней). */
  maxChecksPerDay: 5_000,
  /** Сколько прошлых агрегатов читать для динамики. */
  maxPreviousRows: 5_000,
} as const;

export interface NeuroAggregateHandlerOptions {
  now?: () => Date;
  geoWindowDays?: number;
  maxChecksPerDay?: number;
}

export interface NeuroAggregateSetReport {
  setId: string;
  setName: string;
  domain: string;
  trackedSetHash: string;
  metrics: NeuroDailyMetricRecord[];
  dynamics: MetricDelta[];
  previousDate: string | null;
  checked: number;
  ok: number;
}

export interface NeuroBotAccessSummary {
  robotsFound: boolean;
  allowedCount: number;
  blockedCount: number;
  llmsTxt: { found: boolean; valid: boolean | null; status: number | null } | null;
  llmsTxtCoverage: { crawlUrls: number; listed: number; missing: number } | null;
}

export interface NeuroAggregateReport {
  date: string;
  projectId: string;
  promptSetId: string | null;
  baseSize: number;
  engines: string[];
  sets: NeuroAggregateSetReport[];
  totals: {
    checked: number;
    ok: number;
    mentionRate: number | null;
    citationRate: number | null;
    citationCount: number;
    geoRank: number | null;
  };
  botAccess: NeuroBotAccessSummary | null;
  notes: string[];
}

const MSK_OFFSET = "+03:00";
const DAY_MS = 86_400_000;

/** Границы суток по MSK: `checked_at` — timestamptz, дата агрегата — MSK. */
export function mskDayBounds(date: string): { since: Date; until: Date } {
  return {
    since: new Date(`${date}T00:00:00.000${MSK_OFFSET}`),
    until: new Date(`${date}T23:59:59.999${MSK_OFFSET}`),
  };
}

function shiftDate(date: string, days: number): string {
  const base = new Date(`${date}T00:00:00.000${MSK_OFFSET}`);
  return mskDate(new Date(base.getTime() + days * DAY_MS));
}

function payloadString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadEngines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function botAccessSummary(value: unknown): NeuroBotAccessSummary | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const llms = record.llmsTxt && typeof record.llmsTxt === "object"
    ? record.llmsTxt as Record<string, unknown>
    : null;
  const coverage = record.llmsTxtCoverage && typeof record.llmsTxtCoverage === "object"
    ? record.llmsTxtCoverage as Record<string, unknown>
    : null;
  const crawlUrls = finiteNumber(coverage?.crawlUrls);
  const listed = finiteNumber(coverage?.listed);
  const missing = finiteNumber(coverage?.missing);
  return {
    robotsFound: record.robotsFound === true,
    allowedCount: finiteNumber(record.allowedCount) ?? 0,
    blockedCount: finiteNumber(record.blockedCount) ?? 0,
    llmsTxt: llms ? {
      found: llms.found === true,
      valid: typeof llms.valid === "boolean" ? llms.valid : null,
      status: finiteNumber(llms.status),
    } : null,
    llmsTxtCoverage: coverage && crawlUrls !== null && listed !== null && missing !== null
      ? { crawlUrls, listed, missing }
      : null,
  };
}

function brandMentionCount(value: Record<string, unknown>): boolean {
  const count = value.count;
  return typeof count === "number" && Number.isFinite(count) && count > 0;
}

function competitorMentions(value: Record<string, unknown>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [name, raw] of Object.entries(value)) {
    const count =
      typeof raw === "number"
        ? raw
        : raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).count === "number"
          ? ((raw as Record<string, unknown>).count as number)
          : null;
    if (count === null || !Number.isFinite(count) || count <= 0) continue;
    result[name] = count;
  }
  return result;
}

function toAggregateCheck(row: AiCheckRow): AggregateCheck {
  return {
    engine: row.engine,
    status: row.status,
    intentName: row.intentName,
    brandMentioned: brandMentionCount(row.brandMentions),
    siteCited: row.siteCited,
    siteSourcePosition: row.siteSourcePosition,
    citationQuality: row.citationQuality,
    sentiment: row.sentiment,
    sentimentScore: row.sentimentScore,
    sentimentAspects: row.sentimentAspects,
    competitorMentions: competitorMentions(row.competitorMentions),
    sourceDomains: row.sources
      .map((source) => source.domain)
      .filter((domain): domain is string => typeof domain === "string" && domain.length > 0),
  };
}

function toDailyRecord(
  projectId: string,
  setId: string,
  date: string,
  metric: NeuroDailyMetricRecord,
): NeuroMetricDailyRecord {
  return {
    projectId,
    setId,
    engine: metric.engine,
    date,
    promptsChecked: metric.promptsChecked,
    mentionRate: metric.mentionRate,
    citationRate: metric.citationRate,
    avgSourcePosition: metric.avgSourcePosition,
    sov: metric.sov,
    sovTracked: metric.sovTracked,
    geoRank: metric.geoRank,
    intentMentionRate: metric.intentMentionRate ?? null,
    citationQualityCounts: metric.citationQualityCounts ?? {},
    baseSize: metric.baseSize,
    breakdown: metric.breakdown,
    trackedSetHash: metric.trackedSetHash,
  };
}

/** Последний агрегат до даты `date` (для динамики). */
function latestBefore(
  rows: readonly NeuroMetricDailyRow[],
  date: string,
): { date: string; rows: NeuroMetricDailyRow[] } | null {
  let latest: string | null = null;
  for (const row of rows) {
    if (row.date >= date) continue;
    if (latest === null || row.date > latest) latest = row.date;
  }
  if (latest === null) return null;
  return { date: latest, rows: rows.filter((row) => row.date === latest) };
}

function toMetricRecord(row: NeuroMetricDailyRow): NeuroDailyMetricRecord {
  return {
    engine: row.engine,
    promptsChecked: row.promptsChecked,
    mentionRate: row.mentionRate,
    citationRate: row.citationRate,
    avgSourcePosition: row.avgSourcePosition,
    sov: row.sov,
    sovTracked: row.sovTracked,
    geoRank: row.geoRank,
    intentMentionRate: row.intentMentionRate ?? null,
    citationQualityCounts: row.citationQualityCounts ?? {},
    baseSize: row.baseSize,
    trackedSetHash: row.trackedSetHash ?? "",
    breakdown: row.breakdown,
  };
}

async function resolveSets(
  store: DomainStore,
  projectId: string,
  promptSetId: string | null,
): Promise<NeuroPromptSetRow[]> {
  if (promptSetId !== null) {
    const set = await store.getNeuroPromptSet(promptSetId);
    if (set === null) {
      throw new JobError("validation", "neuro_aggregate: набор промптов не найден");
    }
    if (set.projectId !== projectId) {
      throw new JobError("validation", "neuro_aggregate: набор принадлежит другому проекту");
    }
    return [set];
  }
  const sets = await store.listNeuroPromptSets(projectId);
  if (sets.length === 0) {
    throw new JobError("validation", "neuro_aggregate: у проекта нет наборов промптов");
  }
  return sets;
}

export function createNeuroAggregateHandler(
  store: DomainStore,
  options: NeuroAggregateHandlerOptions = {},
): JobHandler {
  return {
    id: "neuro_aggregate",
    kinds: ["neuro_aggregate"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const payload = ctx.job.payload;
      const projectId = payloadString(payload.projectId);
      if (projectId === null) {
        throw new JobError("validation", "neuro_aggregate: нужен payload.projectId");
      }

      const now = options.now ?? (() => new Date());
      const date = payloadString(payload.date) ?? mskDate(now());
      const promptSetId = payloadString(payload.promptSetId);
      const engines = payloadEngines(payload.engines);
      const maxChecks = options.maxChecksPerDay ?? NEURO_AGGREGATE_LIMITS.maxChecksPerDay;
      const geoWindowDays = options.geoWindowDays ?? NEURO_AGGREGATE_LIMITS.geoWindowDays;

      const sets = await resolveSets(store, projectId, promptSetId);
      const { since, until } = mskDayBounds(date);
      const geoSince = new Date(now().getTime() - geoWindowDays * DAY_MS);
      const previousDay = shiftDate(date, -1);

      const baseSize = await store.countAiChecks(projectId);
      const geoBase = await store.listDomainCitationCounts(projectId, geoSince);

      const setReports: NeuroAggregateSetReport[] = [];
      const records: NeuroMetricDailyRecord[] = [];
      const notes: string[] = [];
      const run = await ctx.queue.getRun(ctx.job.runId);
      const botAccess = botAccessSummary(run?.manifest.aiBotAccess);
      if (!botAccess) notes.push("ai_bot_access/llms.txt не проверялись в этом run");
      const setGeoRanks: Array<number | null> = [];
      const visibilityDrops: Array<{ setName: string; engine: string; delta: number }> = [];
      let totalChecked = 0;
      let totalOk = 0;
      let totalMentioned = 0;
      let totalCited = 0;
      let totalCitations = 0;

      for (const set of sets) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "neuro_aggregate aborted");
        }

        const checks = await store.listAiChecks({
          projectId,
          setId: set.id,
          ...(engines.length > 0 ? { engines } : {}),
          since,
          until,
          limit: maxChecks,
        });
        const mapped = checks.map(toAggregateCheck);

        const aggregate: DailyAggregateResult = aggregateDaily({
          date,
          ourDomain: set.domain,
          tracked: set.competitors,
          checks: mapped,
          geoBase,
          baseSize,
        });
        const geo: GeoRankResult = computeGeoRank({ ourDomain: set.domain, base: geoBase });

        for (const note of aggregate.notes) {
          if (!notes.includes(note)) notes.push(note);
        }

        const previousRows = await store.listNeuroMetricsDaily({
          projectId,
          setId: set.id,
          until: previousDay,
          limit: NEURO_AGGREGATE_LIMITS.maxPreviousRows,
        });
        const previous = latestBefore(previousRows, date);
        const dynamics = computeDynamics(
          aggregate.metrics,
          previous === null ? [] : previous.rows.map(toMetricRecord),
        );
        for (const note of dynamics.notes) {
          if (!notes.includes(note)) notes.push(note);
        }
        for (const delta of dynamics.deltas) {
          if (delta.mentionRateDelta !== null && delta.mentionRateDelta <= -0.05 && delta.mentionRate !== null) {
            visibilityDrops.push({
              setName: set.name,
              engine: delta.engine,
              delta: delta.mentionRateDelta,
            });
          }
        }

        for (const metric of aggregate.metrics) {
          records.push(toDailyRecord(projectId, set.id, date, metric));
        }

        const okChecks = mapped.filter((check) => check.status === "ok");
        const okCount = okChecks.length;
        const mentioned = okChecks.filter((check) => check.brandMentioned).length;
        const cited = okChecks.filter((check) => check.siteCited).length;

        totalChecked += mapped.length;
        totalOk += okCount;
        totalMentioned += mentioned;
        totalCited += cited;
        totalCitations += geo.ourCitations;
        setGeoRanks.push(geo.value);

        setReports.push({
          setId: set.id,
          setName: set.name,
          domain: set.domain,
          trackedSetHash: aggregate.trackedSetHash,
          metrics: aggregate.metrics,
          dynamics: dynamics.deltas,
          previousDate: previous?.date ?? null,
          checked: mapped.length,
          ok: okCount,
        });

        if (checks.length >= maxChecks) {
          notes.push(
            `набор ${set.name}: прочитано ${checks.length} проверок за ${date} — возможен обрезанный день (лимит ${maxChecks})`,
          );
        }
      }

      const written = await store.saveNeuroMetricsDaily(records);

      const domains = new Set(setReports.map((set) => set.domain.toLowerCase()));
      const geoRank = domains.size === 1 ? (setGeoRanks[0] ?? null) : null;
      if (domains.size > 1) {
        notes.push(
          "в агрегате несколько доменов — общий GEO Rank не считается, смотрите значения по наборам (§13.9)",
        );
      }
      if (records.length === 0) {
        notes.push(`за ${date} нечего агрегировать — строки neuro_metrics_daily не создавались`);
      }

      const report: NeuroAggregateReport = {
        date,
        projectId,
        promptSetId,
        baseSize,
        engines,
        sets: setReports,
        totals: {
          checked: totalChecked,
          ok: totalOk,
          mentionRate: totalOk === 0 ? null : Math.round((totalMentioned / totalOk) * 10_000) / 10_000,
          citationRate: totalOk === 0 ? null : Math.round((totalCited / totalOk) * 10_000) / 10_000,
          citationCount: totalCitations,
          geoRank,
        },
        botAccess,
        notes,
      };

      await store.updateRunManifest(ctx.job.runId, { neuroMetrics: report });

      if (visibilityDrops.length > 0) {
        await emitRunNotification(ctx, store, {
          projectId,
          kind: "neuro_visibility_drop",
          severity: "warning",
          titleRu: "Снижение нейро-видимости",
          bodyRu: visibilityDrops
            .slice(0, 5)
            .map((drop) => `${drop.setName}/${drop.engine}: ${Math.round(drop.delta * 100)} п.п. к прошлому срезу`)
            .join("; ")
            .slice(0, 2_000),
          entityType: "run",
          entityId: ctx.job.runId,
          actionRequired: false,
        });
      }

      ctx.log.info("neuro_aggregate finished", {
        projectId,
        date,
        sets: setReports.length,
        rows: written,
        checked: totalChecked,
        ok: totalOk,
        geoRank,
      });

      return { completeness: 1 };
    },
  };
}
