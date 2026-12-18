import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  aiChecks,
  neuroEngineHealth,
  neuroEngineHealthHistory,
  neuroMetricsDaily,
  neuroPrompts,
  neuroPromptSets,
  type AiCheckSource,
} from "../schema/index";

/**
 * F-T2-18 §13.3–13.6: промпт-наборы и накопленная база `ai_checks`.
 *
 * `ai_checks` — append-only: каждая проверка остаётся навсегда, агрегаты
 * считаются отдельно (F-T2-19). Поэтому здесь нет update/delete.
 */

export interface NeuroPromptSetRow {
  id: string;
  projectId: string;
  name: string;
  brand: string;
  domain: string;
  competitors: string[];
  region: string | null;
  language: string;
}

export interface NeuroPromptRow {
  id: string;
  setId: string;
  text: string;
  intentName: string | null;
  variations: string[];
  intentTag: string | null;
  priority: number;
  /** active|paused: пауза исключает промпт из проверок. */
  status: string;
}

export interface NeuroPromptSetRecord {
  projectId: string;
  name: string;
  brand: string;
  domain: string;
  competitors?: readonly string[];
  region?: string | null;
  language?: string;
}

export interface NeuroPromptSetPatch {
  name?: string;
  brand?: string;
  domain?: string;
  competitors?: readonly string[];
  region?: string | null;
  language?: string;
}

export interface NeuroPromptRecord {
  text: string;
  intentName?: string | null;
  /** Патч v3.8.1 §1: дополнительные формулировки интента (text — главная). */
  variations?: readonly string[];
  intentTag?: string | null;
  priority?: number;
}

export async function findNeuroPromptSet(
  db: Database,
  projectId: string,
  name: string,
): Promise<NeuroPromptSetRow | null> {
  const rows = await db
    .select({
      id: neuroPromptSets.id,
      projectId: neuroPromptSets.projectId,
      name: neuroPromptSets.name,
      brand: neuroPromptSets.brand,
      domain: neuroPromptSets.domain,
      competitors: neuroPromptSets.competitors,
      region: neuroPromptSets.region,
      language: neuroPromptSets.language,
    })
    .from(neuroPromptSets)
    .where(and(eq(neuroPromptSets.projectId, projectId), eq(neuroPromptSets.name, name)))
    .limit(1);
  return rows[0] ?? null;
}

export async function getNeuroPromptSet(
  db: Database,
  setId: string,
): Promise<NeuroPromptSetRow | null> {
  const rows = await db
    .select({
      id: neuroPromptSets.id,
      projectId: neuroPromptSets.projectId,
      name: neuroPromptSets.name,
      brand: neuroPromptSets.brand,
      domain: neuroPromptSets.domain,
      competitors: neuroPromptSets.competitors,
      region: neuroPromptSets.region,
      language: neuroPromptSets.language,
    })
    .from(neuroPromptSets)
    .where(eq(neuroPromptSets.id, setId))
    .limit(1);
  return rows[0] ?? null;
}

/** Все наборы проекта — вход дневного агрегата (§13.6). */
export async function listNeuroPromptSets(
  db: Database,
  projectId: string,
): Promise<NeuroPromptSetRow[]> {
  return db
    .select({
      id: neuroPromptSets.id,
      projectId: neuroPromptSets.projectId,
      name: neuroPromptSets.name,
      brand: neuroPromptSets.brand,
      domain: neuroPromptSets.domain,
      competitors: neuroPromptSets.competitors,
      region: neuroPromptSets.region,
      language: neuroPromptSets.language,
    })
    .from(neuroPromptSets)
    .where(eq(neuroPromptSets.projectId, projectId))
    .orderBy(asc(neuroPromptSets.createdAt), asc(neuroPromptSets.name));
}

export async function createNeuroPromptSet(
  db: Database,
  record: NeuroPromptSetRecord,
): Promise<string> {
  const rows = await db
    .insert(neuroPromptSets)
    .values({
      projectId: record.projectId,
      name: record.name,
      brand: record.brand,
      domain: record.domain,
      competitors: [...(record.competitors ?? [])],
      region: record.region ?? null,
      language: record.language ?? "ru",
    })
    .returning({ id: neuroPromptSets.id });
  const id = rows[0]?.id;
  if (!id) throw new Error("не удалось создать нейро-набор промптов");
  return id;
}

/** Обновление метаданных набора (имя, бренд, конкуренты, регион, язык). */
export async function updateNeuroPromptSet(
  db: Database,
  setId: string,
  patch: NeuroPromptSetPatch,
): Promise<NeuroPromptSetRow | null> {
  const values: Record<string, unknown> = {};
  if (patch.name !== undefined) values.name = patch.name;
  if (patch.brand !== undefined) values.brand = patch.brand;
  if (patch.domain !== undefined) values.domain = patch.domain;
  if (patch.competitors !== undefined) values.competitors = [...patch.competitors];
  if (patch.region !== undefined) values.region = patch.region;
  if (patch.language !== undefined) values.language = patch.language;
  if (Object.keys(values).length === 0) return getNeuroPromptSet(db, setId);
  await db.update(neuroPromptSets).set(values).where(eq(neuroPromptSets.id, setId));
  return getNeuroPromptSet(db, setId);
}

/**
 * Удаление промптов из набора. ВНИМАНИЕ: ai_checks ссылаются на промпты
 * каскадом — вместе с промптом удаляется история его проверок.
 */
export async function deleteNeuroPrompts(
  db: Database,
  setId: string,
  promptIds: readonly string[],
): Promise<number> {
  if (promptIds.length === 0) return 0;
  const rows = await db
    .delete(neuroPrompts)
    .where(and(eq(neuroPrompts.setId, setId), inArray(neuroPrompts.id, [...promptIds])))
    .returning({ id: neuroPrompts.id });
  return rows.length;
}

/**
 * Удаление набора целиком: каскадно сносятся промпты, их ai_checks
 * и дневные агрегаты neuro_metrics_daily. Только по явному подтверждению.
 */
export async function deleteNeuroPromptSet(db: Database, setId: string): Promise<boolean> {
  const rows = await db
    .delete(neuroPromptSets)
    .where(eq(neuroPromptSets.id, setId))
    .returning({ id: neuroPromptSets.id });
  return rows.length > 0;
}

/**
 * Добавляет только отсутствующие промпты и возвращает весь набор.
 * Дубли по тексту не создаются: иначе база проверок размножалась бы копиями.
 */
export async function upsertNeuroPrompts(
  db: Database,
  setId: string,
  prompts: readonly NeuroPromptRecord[],
): Promise<NeuroPromptRow[]> {
  const existing = await db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentName: neuroPrompts.intentName,
      variations: neuroPrompts.variations,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
      status: neuroPrompts.status,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId));

  const byText = new Map(existing.map((row) => [row.text, row]));
  const missing = prompts.filter((prompt) => !byText.has(prompt.text.trim()));
  if (missing.length > 0) {
    await db.insert(neuroPrompts).values(
      missing.map((prompt, index) => ({
        setId,
        text: prompt.text.trim(),
        intentName: prompt.intentName ?? null,
        variations: [...(prompt.variations ?? [])],
        intentTag: prompt.intentTag ?? null,
        priority: prompt.priority ?? index,
      })),
    );
  }

  return db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentName: neuroPrompts.intentName,
      variations: neuroPrompts.variations,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
      status: neuroPrompts.status,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId))
    .orderBy(asc(neuroPrompts.priority), asc(neuroPrompts.text));
}

export interface NeuroPromptPatch {
  text?: string;
  intentName?: string | null;
  intentTag?: string | null;
  variations?: readonly string[];
  priority?: number;
  status?: "active" | "paused";
}

/** Точечная правка промпта набора: текст, интент, вариации, приоритет, пауза. */
export async function updateNeuroPrompt(
  db: Database,
  setId: string,
  promptId: string,
  patch: NeuroPromptPatch,
): Promise<NeuroPromptRow | null> {
  const values: Record<string, unknown> = {};
  if (patch.text !== undefined) values.text = patch.text.trim();
  if (patch.intentName !== undefined) values.intentName = patch.intentName;
  if (patch.intentTag !== undefined) values.intentTag = patch.intentTag;
  if (patch.variations !== undefined) values.variations = [...patch.variations];
  if (patch.priority !== undefined) values.priority = patch.priority;
  if (patch.status !== undefined) values.status = patch.status;
  if (Object.keys(values).length === 0) return null;
  const [row] = await db
    .update(neuroPrompts)
    .set(values)
    .where(and(eq(neuroPrompts.setId, setId), eq(neuroPrompts.id, promptId)))
    .returning({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentName: neuroPrompts.intentName,
      variations: neuroPrompts.variations,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
      status: neuroPrompts.status,
    });
  return row ?? null;
}

export async function listNeuroPrompts(
  db: Database,
  setId: string,
  limit = 20,
): Promise<NeuroPromptRow[]> {
  return db
    .select({
      id: neuroPrompts.id,
      setId: neuroPrompts.setId,
      text: neuroPrompts.text,
      intentName: neuroPrompts.intentName,
      variations: neuroPrompts.variations,
      intentTag: neuroPrompts.intentTag,
      priority: neuroPrompts.priority,
      status: neuroPrompts.status,
    })
    .from(neuroPrompts)
    .where(eq(neuroPrompts.setId, setId))
    .orderBy(asc(neuroPrompts.priority), asc(neuroPrompts.text))
    .limit(limit);
}

export interface AiCheckRecord {
  promptId: string;
  engine: string;
  region: string | null;
  device?: string;
  /** Запуск, создавший проверку (трассировка). */
  runId?: string | null;
  /** Номер повтора промпта в серии (1-based). */
  repeat?: number | null;
  checkedAt?: Date;
  answerRef: string | null;
  screenshotRef: string | null;
  answerText: string | null;
  sources: readonly AiCheckSource[];
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  fanoutQueries: readonly string[];
  siteCited: boolean;
  siteSourcePosition: number | null;
  /** Патч v3.8.1 §2: качество цитирования (эвристика/LLM); default unknown. */
  citationQuality?: string;
  /** Спека neuro-sentiment: тональность упоминаний бренда (null — не оценивалось). */
  sentiment?: string | null;
  /** Непрерывный скор тональности -1..1. */
  sentimentScore?: number | null;
  /** Аспекты тональности бренда. */
  sentimentAspects?: Record<string, { sentiment?: string; note?: string | null }> | null;
  status: string;
  sessionId?: string | null;
}

export interface AiCheckRow {
  id: string;
  promptId: string;
  promptText: string;
  /** Имя интента промпта — вход intent_mention_rate в агрегате. */
  intentName: string | null;
  runId: string | null;
  repeat: number | null;
  engine: string;
  region: string | null;
  checkedAt: Date;
  answerRef: string | null;
  screenshotRef: string | null;
  answerText: string | null;
  sources: AiCheckSource[];
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  siteCited: boolean;
  siteSourcePosition: number | null;
  citationQuality: string;
  sentiment: string | null;
  sentimentScore: number | null;
  sentimentAspects: Record<string, { sentiment?: string; note?: string | null }>;
  status: string;
  sessionId: string | null;
}

export async function saveAiChecks(
  db: Database,
  records: readonly AiCheckRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db.insert(aiChecks).values(
    records.map((record) => ({
      promptId: record.promptId,
      engine: record.engine,
      region: record.region,
      device: record.device ?? "desktop",
      runId: record.runId ?? null,
      repeat: record.repeat ?? null,
      ...(record.checkedAt ? { checkedAt: record.checkedAt } : {}),
      answerRef: record.answerRef,
      screenshotRef: record.screenshotRef,
      answerText: record.answerText,
      sources: [...record.sources],
      brandMentions: record.brandMentions,
      competitorMentions: record.competitorMentions,
      fanoutQueries: [...record.fanoutQueries],
      siteCited: record.siteCited,
      siteSourcePosition: record.siteSourcePosition,
      citationQuality: record.citationQuality ?? "unknown",
      sentiment: record.sentiment ?? null,
      sentimentScore: record.sentimentScore ?? null,
      sentimentAspects: record.sentimentAspects ?? {},
      status: record.status,
      sessionId: record.sessionId ?? null,
    })),
  );
  return records.length;
}

export interface ListAiChecksQuery {
  projectId: string;
  /** Только проверки одного промпта (экран «Ответы»). */
  promptId?: string;
  setId?: string;
  engines?: readonly string[];
  since?: Date;
  /** Верхняя граница окна (для дневного агрегата). */
  until?: Date;
  /** Только эти статусы (агрегат берёт `ok` отдельно, но фильтр полезен). */
  statuses?: readonly string[];
  limit?: number;
}

/** Проверки проекта, свежие сверху (join через набор промптов). */
export async function listAiChecks(
  db: Database,
  query: ListAiChecksQuery,
): Promise<AiCheckRow[]> {
  const filters = [eq(neuroPromptSets.projectId, query.projectId)];
  if (query.promptId) filters.push(eq(aiChecks.promptId, query.promptId));
  if (query.setId) filters.push(eq(neuroPrompts.setId, query.setId));
  if (query.engines && query.engines.length > 0) {
    filters.push(inArray(aiChecks.engine, [...query.engines]));
  }
  if (query.statuses && query.statuses.length > 0) {
    filters.push(inArray(aiChecks.status, [...query.statuses]));
  }
  if (query.since) {
    filters.push(gte(aiChecks.checkedAt, query.since));
  }
  if (query.until) {
    filters.push(lte(aiChecks.checkedAt, query.until));
  }

  const rows = await db
    .select({
      id: aiChecks.id,
      promptId: aiChecks.promptId,
      promptText: neuroPrompts.text,
      intentName: neuroPrompts.intentName,
      runId: aiChecks.runId,
      repeat: aiChecks.repeat,
      engine: aiChecks.engine,
      region: aiChecks.region,
      checkedAt: aiChecks.checkedAt,
      answerRef: aiChecks.answerRef,
      screenshotRef: aiChecks.screenshotRef,
      answerText: aiChecks.answerText,
      sources: aiChecks.sources,
      brandMentions: aiChecks.brandMentions,
      competitorMentions: aiChecks.competitorMentions,
      siteCited: aiChecks.siteCited,
      siteSourcePosition: aiChecks.siteSourcePosition,
      citationQuality: aiChecks.citationQuality,
      sentiment: aiChecks.sentiment,
      sentimentScore: aiChecks.sentimentScore,
      sentimentAspects: aiChecks.sentimentAspects,
      status: aiChecks.status,
      sessionId: aiChecks.sessionId,
    })
    .from(aiChecks)
    .innerJoin(neuroPrompts, eq(neuroPrompts.id, aiChecks.promptId))
    .innerJoin(neuroPromptSets, eq(neuroPromptSets.id, neuroPrompts.setId))
    .where(and(...filters))
    .orderBy(desc(aiChecks.checkedAt))
    .limit(query.limit ?? 500);

  return rows;
}

/** Размер накопленной базы проекта (§13.6: база растёт бессрочно). */
export async function countAiChecks(db: Database, projectId: string): Promise<number> {
  const result = await db.execute<{ count: string }>(sql`
    SELECT count(*)::text AS count
    FROM ${aiChecks}
    INNER JOIN ${neuroPrompts} ON ${neuroPrompts.id} = ${aiChecks.promptId}
    INNER JOIN ${neuroPromptSets} ON ${neuroPromptSets.id} = ${neuroPrompts.setId}
    WHERE ${neuroPromptSets.projectId} = ${projectId}
  `);
  return Number(result.rows[0]?.count ?? 0);
}

export interface DomainCitationCountRow {
  domain: string;
  citations: number;
  checks: number;
}

/**
 * §13.9: цитирования доменов в источниках ответов проекта за окно — знаменатель
 * GEO Rank. Считаются только `ok`-проверки: отказ движка не цитирование.
 */
export async function listDomainCitationCounts(
  db: Database,
  projectId: string,
  since: Date,
): Promise<DomainCitationCountRow[]> {
  const result = await db.execute<{ domain: string; citations: string; checks: string }>(sql`
    SELECT src->>'domain' AS domain,
           count(*)::text AS citations,
           count(DISTINCT ${aiChecks.id})::text AS checks
    FROM ${aiChecks}
    INNER JOIN ${neuroPrompts} ON ${neuroPrompts.id} = ${aiChecks.promptId}
    INNER JOIN ${neuroPromptSets} ON ${neuroPromptSets.id} = ${neuroPrompts.setId}
    CROSS JOIN LATERAL jsonb_array_elements(${aiChecks.sources}) AS src
    WHERE ${neuroPromptSets.projectId} = ${projectId}
      AND ${aiChecks.status} = 'ok'
      AND ${aiChecks.checkedAt} >= ${since}
      AND src->>'domain' IS NOT NULL
    GROUP BY 1
    ORDER BY 2 DESC
  `);
  return result.rows.map((row) => ({
    domain: row.domain,
    citations: Number(row.citations),
    checks: Number(row.checks),
  }));
}

export interface NeuroMetricDailyRecord {
  projectId: string;
  setId: string;
  engine: string;
  /** `YYYY-MM-DD` (MSK). */
  date: string;
  promptsChecked: number;
  mentionRate: number | null;
  citationRate: number | null;
  avgSourcePosition: number | null;
  sov: number | null;
  sovTracked: number | null;
  geoRank: number | null;
  /** Патч v3.8.1 §1: доля вариаций с упоминанием бренда. */
  intentMentionRate?: number | null;
  /** Патч v3.8.1 §2: счётчики citation_quality. */
  citationQualityCounts?: Record<string, number>;
  baseSize: number;
  breakdown: Record<string, unknown>;
  trackedSetHash: string | null;
}

export interface NeuroMetricDailyRow extends NeuroMetricDailyRecord {
  id: string;
}

/** Идемпотентная запись агрегата: повторный расчёт перезаписывает строку. */
export async function saveNeuroMetricsDaily(
  db: Database,
  records: readonly NeuroMetricDailyRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db
    .insert(neuroMetricsDaily)
    .values(
      records.map((record) => ({
        projectId: record.projectId,
        setId: record.setId,
        engine: record.engine,
        date: record.date,
        promptsChecked: record.promptsChecked,
        mentionRate: record.mentionRate,
        citationRate: record.citationRate,
        avgSourcePosition: record.avgSourcePosition,
        sov: record.sov,
        sovTracked: record.sovTracked,
        geoRank: record.geoRank,
        intentMentionRate: record.intentMentionRate ?? null,
        citationQualityCounts: record.citationQualityCounts ?? {},
        baseSize: record.baseSize,
        breakdown: record.breakdown,
        trackedSetHash: record.trackedSetHash,
      })),
    )
    .onConflictDoUpdate({
      target: [
        neuroMetricsDaily.projectId,
        neuroMetricsDaily.setId,
        neuroMetricsDaily.engine,
        neuroMetricsDaily.date,
      ],
      set: {
        promptsChecked: sql`excluded.prompts_checked`,
        mentionRate: sql`excluded.mention_rate`,
        citationRate: sql`excluded.citation_rate`,
        avgSourcePosition: sql`excluded.avg_source_position`,
        sov: sql`excluded.sov`,
        sovTracked: sql`excluded.sov_tracked`,
        geoRank: sql`excluded.geo_rank`,
        intentMentionRate: sql`excluded.intent_mention_rate`,
        citationQualityCounts: sql`excluded.citation_quality_counts`,
        baseSize: sql`excluded.base_size`,
        breakdown: sql`excluded.breakdown`,
        trackedSetHash: sql`excluded.tracked_set_hash`,
      },
    });
  return records.length;
}

export interface ListNeuroMetricsQuery {
  projectId: string;
  setId?: string;
  engines?: readonly string[];
  /** Включительно, `YYYY-MM-DD`. */
  since?: string;
  /** Включительно, `YYYY-MM-DD`. */
  until?: string;
  limit?: number;
}

export async function listNeuroMetricsDaily(
  db: Database,
  query: ListNeuroMetricsQuery,
): Promise<NeuroMetricDailyRow[]> {
  const filters = [eq(neuroMetricsDaily.projectId, query.projectId)];
  if (query.setId) filters.push(eq(neuroMetricsDaily.setId, query.setId));
  if (query.engines && query.engines.length > 0) {
    filters.push(inArray(neuroMetricsDaily.engine, [...query.engines]));
  }
  if (query.since) filters.push(gte(neuroMetricsDaily.date, query.since));
  if (query.until) filters.push(lte(neuroMetricsDaily.date, query.until));

  return db
    .select({
      id: neuroMetricsDaily.id,
      projectId: neuroMetricsDaily.projectId,
      setId: neuroMetricsDaily.setId,
      engine: neuroMetricsDaily.engine,
      date: neuroMetricsDaily.date,
      promptsChecked: neuroMetricsDaily.promptsChecked,
      mentionRate: neuroMetricsDaily.mentionRate,
      citationRate: neuroMetricsDaily.citationRate,
      avgSourcePosition: neuroMetricsDaily.avgSourcePosition,
      sov: neuroMetricsDaily.sov,
      sovTracked: neuroMetricsDaily.sovTracked,
      geoRank: neuroMetricsDaily.geoRank,
      baseSize: neuroMetricsDaily.baseSize,
      breakdown: neuroMetricsDaily.breakdown,
      trackedSetHash: neuroMetricsDaily.trackedSetHash,
    })
    .from(neuroMetricsDaily)
    .where(and(...filters))
    .orderBy(asc(neuroMetricsDaily.date), asc(neuroMetricsDaily.engine))
    .limit(query.limit ?? 1_000);
}



// ---
// Патч v3.8.1 §4: статусы парсеров (canary drift).
// ---

export type NeuroEngineHealthStatus = "ok" | "drifted" | "paused";

export interface NeuroEngineHealthRow {
  engine: string;
  status: NeuroEngineHealthStatus;
  reason: string | null;
  driftPercent: number | null;
  lastCanaryAt: Date | null;
  updatedAt: Date;
}

/** Текущий статус парсера движка; нет строки = ok. */
export async function getNeuroEngineHealth(
  db: Database,
  engine: string,
): Promise<NeuroEngineHealthRow | null> {
  const rows = await db
    .select()
    .from(neuroEngineHealth)
    .where(eq(neuroEngineHealth.engine, engine))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    engine: row.engine,
    status: row.status as NeuroEngineHealthStatus,
    reason: row.reason,
    driftPercent: row.driftPercent,
    lastCanaryAt: row.lastCanaryAt,
    updatedAt: row.updatedAt,
  };
}

export async function listNeuroEngineHealth(db: Database): Promise<NeuroEngineHealthRow[]> {
  const rows = await db.select().from(neuroEngineHealth);
  return rows.map((row) => ({
    engine: row.engine,
    status: row.status as NeuroEngineHealthStatus,
    reason: row.reason,
    driftPercent: row.driftPercent,
    lastCanaryAt: row.lastCanaryAt,
    updatedAt: row.updatedAt,
  }));
}

/** Идемпотентная запись статуса: canary перезаписывает строку движка. */
export async function upsertNeuroEngineHealth(db: Database, record: {
  engine: string;
  status: NeuroEngineHealthStatus;
  reason?: string | null;
  driftPercent?: number | null;
  lastCanaryAt?: Date;
}): Promise<void> {
  await db
    .insert(neuroEngineHealth)
    .values({
      engine: record.engine,
      status: record.status,
      reason: record.reason ?? null,
      driftPercent: record.driftPercent ?? null,
      lastCanaryAt: record.lastCanaryAt ?? new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: neuroEngineHealth.engine,
      set: {
        status: sql`excluded.status`,
        reason: sql`excluded.reason`,
        driftPercent: sql`excluded.drift_percent`,
        lastCanaryAt: sql`excluded.last_canary_at`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
  // История: текущий статус перезаписывается, история остаётся для разбора дрейфа.
  await db.insert(neuroEngineHealthHistory).values({
    engine: record.engine,
    status: record.status,
    reason: record.reason ?? null,
    driftPercent: record.driftPercent ?? null,
    checkedAt: record.lastCanaryAt ?? new Date(),
  });
}

export async function listNeuroEngineHealthHistory(
  db: Database,
  input: { engine: string; limit?: number },
): Promise<Array<{ status: string; reason: string | null; driftPercent: number | null; checkedAt: Date }>> {
  return db
    .select({
      status: neuroEngineHealthHistory.status,
      reason: neuroEngineHealthHistory.reason,
      driftPercent: neuroEngineHealthHistory.driftPercent,
      checkedAt: neuroEngineHealthHistory.checkedAt,
    })
    .from(neuroEngineHealthHistory)
    .where(eq(neuroEngineHealthHistory.engine, input.engine))
    .orderBy(desc(neuroEngineHealthHistory.checkedAt))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 500));
}

// --- GEO dashboard (docs/specs/neuro-dashboard.md) ---

export interface LatestNeuroPromptCheckRow {
  promptId: string;
  setId: string;
  promptText: string;
  engine: string;
  status: string;
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  siteCited: boolean;
  sentimentScore: number | null;
}

/**
 * Последняя ok-проверка на пару (промпт, движок) за последние `days` дней.
 * DISTINCT ON гарантирует ровно одну строку на движок — дашборд не должен
 * видеть смесь старых и новых ответов.
 */
export async function listLatestNeuroPromptChecks(
  db: Database,
  input: { projectId: string; days?: number; setId?: string; engine?: string },
): Promise<LatestNeuroPromptCheckRow[]> {
  const days = Math.max(1, Math.min(365, input.days ?? 90));
  const setId = input.setId ?? null;
  const engine = input.engine ?? null;
  const result = await db.execute(sql`
    SELECT DISTINCT ON (np.id, c.engine)
           np.id AS "promptId",
           np.set_id AS "setId",
           np.text AS "promptText",
           c.engine,
           c.status,
           c.brand_mentions AS "brandMentions",
           c.competitor_mentions AS "competitorMentions",
           c.site_cited AS "siteCited",
           c.sentiment_score AS "sentimentScore"
    FROM ai_checks c
    JOIN neuro_prompts np ON np.id = c.prompt_id
    JOIN neuro_prompt_sets s ON s.id = np.set_id
    WHERE s.project_id = ${input.projectId}
      AND (${setId}::uuid IS NULL OR np.set_id = ${setId}::uuid)
      AND (${engine}::text IS NULL OR c.engine = ${engine}::text)
      AND c.status = 'ok'
      AND c.checked_at >= now() - make_interval(days => ${days})
    ORDER BY np.id, c.engine, c.checked_at DESC
  `);
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    promptId: row.promptId as string,
    setId: row.setId as string,
    promptText: row.promptText as string,
    engine: row.engine as string,
    status: row.status as string,
    brandMentions: (row.brandMentions ?? {}) as Record<string, unknown>,
    competitorMentions: (row.competitorMentions ?? {}) as Record<string, unknown>,
    siteCited: Boolean(row.siteCited),
    sentimentScore: row.sentimentScore === null ? null : Number(row.sentimentScore),
  }));
}

export interface NeuroPromptWindowAgg {
  promptId: string;
  ok: number;
  mentioned: number;
  cited: number;
}

/**
 * Окно [from, to): сколько ok-проверок было у каждого промпта и сколько
 * из них с упоминанием бренда / цитатой сайта. Для тренда видимости.
 */
export async function aggregateNeuroPromptWindows(
  db: Database,
  input: { projectId: string; from: Date; to: Date; setId?: string; engine?: string },
): Promise<NeuroPromptWindowAgg[]> {
  const setId = input.setId ?? null;
  const engine = input.engine ?? null;
  const result = await db.execute(sql`
    SELECT np.id AS "promptId",
           count(*) FILTER (WHERE c.status = 'ok')::int AS ok,
           count(*) FILTER (
             WHERE c.status = 'ok'
               AND COALESCE((c.brand_mentions->>'count')::int, 0) > 0
           )::int AS mentioned,
           count(*) FILTER (WHERE c.status = 'ok' AND c.site_cited)::int AS cited
    FROM ai_checks c
    JOIN neuro_prompts np ON np.id = c.prompt_id
    JOIN neuro_prompt_sets s ON s.id = np.set_id
    WHERE s.project_id = ${input.projectId}
      AND (${setId}::uuid IS NULL OR np.set_id = ${setId}::uuid)
      AND (${engine}::text IS NULL OR c.engine = ${engine}::text)
      AND c.checked_at >= ${input.from}
      AND c.checked_at < ${input.to}
    GROUP BY np.id
  `);
  return (
    result.rows as Array<{
      promptId: string;
      ok: string | number;
      mentioned: string | number;
      cited: string | number;
    }>
  ).map((row) => ({
    promptId: row.promptId,
    ok: Number(row.ok),
    mentioned: Number(row.mentioned),
    cited: Number(row.cited),
  }));
}
