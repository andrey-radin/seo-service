import { and, desc, eq, gte, ne, sql } from "drizzle-orm";
import type { Database } from "../client";
import { NotFoundError } from "./access";
import {
  competitorCandidates,
  competitorPositions,
  competitorSnapshots,
  keywords,
  keywordSets,
  positions,
  projectCompetitors,
  projects,
  serpCache,
} from "../schema/index";

/**
 * SERP-репозитории (§5.4, §11.7): кэш выдачи, точечные позиции и конкуренты.
 *
 * Кэш живёт 24ч+ и переиспользуется повторным анализом/discovery/отчётом без
 * нового запроса. `positions` — канонические позиции (TopVisor — основной
 * источник); SERP-сбор не перезаписывает каноническую строку TopVisor, а
 * пишет рядом неканоническую, чтобы не терять данные импорта.
 */

export type SerpCacheMethod = "cloud" | "browser";

export interface SerpCacheLookup {
  engine: string;
  query: string;
  region: string;
  device: string;
  method: SerpCacheMethod;
}

export interface SerpCacheRow {
  id: string;
  engine: string;
  query: string;
  region: string;
  device: string;
  method: string;
  provider: string;
  fetchedAt: Date;
  organicResults: unknown[];
  serpFeatures: Record<string, unknown>;
}

export interface SerpCacheRecord extends SerpCacheLookup {
  fetchedAt: Date;
  organicResults: readonly unknown[];
  serpFeatures: Record<string, unknown>;
  provider: string;
  projectId?: string | null;
  originProjectRef?: string | null;
  evidenceRef?: string | null;
}

/** Свежая запись кэша по ключу (engine, query, region, device, method). */
export async function findSerpCache(
  db: Database,
  lookup: SerpCacheLookup,
  maxAgeMs: number,
  now: Date = new Date(),
  projectId?: string,
): Promise<SerpCacheRow | null> {
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const conditions = [
    eq(serpCache.engine, lookup.engine),
    eq(serpCache.query, lookup.query),
    eq(serpCache.region, lookup.region),
    eq(serpCache.device, lookup.device),
    eq(serpCache.method, lookup.method),
    gte(serpCache.fetchedAt, cutoff),
  ];
  // Патч v3.8.1 §6: project-кэш — только записи своего проекта; записи других
  // проектов workspace достаются через findWorkspaceSerpCache с пометкой
  // internal_cache (честная отчётность об источнике результата).
  if (projectId !== undefined) conditions.push(eq(serpCache.projectId, projectId));
  const rows = await db
    .select({
      id: serpCache.id,
      engine: serpCache.engine,
      query: serpCache.query,
      region: serpCache.region,
      device: serpCache.device,
      method: serpCache.method,
      provider: serpCache.provider,
      fetchedAt: serpCache.fetchedAt,
      organicResults: serpCache.organicResults,
      serpFeatures: serpCache.serpFeatures,
    })
    .from(serpCache)
    .where(and(...conditions))
    .orderBy(desc(serpCache.fetchedAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Патч v3.8.1 §6: cross-project cache на уровне workspace.
 *
 * Тот же ключ (engine, query, region, device, method), но без фильтра по
 * проекту: если другой проект workspace уже собирал этот запрос в пределах
 * maxAgeMs (по умолчанию 7 дней), результат переиспользуется с пометкой
 * `internal_cache` — экономия кредитов вместо повторной выдачи.
 */
export interface WorkspaceSerpCacheRow extends SerpCacheRow {
  originProjectId: string | null;
}

export async function findWorkspaceSerpCache(
  db: Database,
  workspaceId: string,
  lookup: SerpCacheLookup,
  maxAgeMs: number,
  now: Date = new Date(),
  excludeProjectId?: string,
): Promise<WorkspaceSerpCacheRow | null> {
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const conditions = [
    eq(projects.workspaceId, workspaceId),
    eq(serpCache.engine, lookup.engine),
    eq(serpCache.query, lookup.query),
    eq(serpCache.region, lookup.region),
    eq(serpCache.device, lookup.device),
    eq(serpCache.method, lookup.method),
    gte(serpCache.fetchedAt, cutoff),
  ];
  if (excludeProjectId !== undefined) {
    conditions.push(ne(serpCache.projectId, excludeProjectId));
  }
  const rows = await db
    .select({
      id: serpCache.id,
      engine: serpCache.engine,
      query: serpCache.query,
      region: serpCache.region,
      device: serpCache.device,
      method: serpCache.method,
      provider: serpCache.provider,
      fetchedAt: serpCache.fetchedAt,
      organicResults: serpCache.organicResults,
      serpFeatures: serpCache.serpFeatures,
      originProjectId: serpCache.projectId,
    })
    .from(serpCache)
    .innerJoin(projects, eq(serpCache.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(desc(serpCache.fetchedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function saveSerpCache(db: Database, record: SerpCacheRecord): Promise<string> {
  const rows = await db
    .insert(serpCache)
    .values({
      engine: record.engine,
      query: record.query,
      region: record.region,
      device: record.device,
      method: record.method,
      fetchedAt: record.fetchedAt,
      organicResults: [...record.organicResults],
      serpFeatures: record.serpFeatures,
      provider: record.provider,
      projectId: record.projectId ?? null,
      originProjectRef: record.originProjectRef ?? null,
      evidenceRef: record.evidenceRef ?? null,
    })
    .returning({ id: serpCache.id });
  const row = rows[0];
  if (!row) throw new Error("serp_cache: вставка не вернула строку");
  return row.id;
}

/** Workspace проекта (для cross-project cache, патч v3.8.1 §6). */
export async function getProjectWorkspaceId(
  db: Database,
  projectId: string,
): Promise<string | null> {
  const rows = await db
    .select({ workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.workspaceId ?? null;
}

export type PositionStatus = "found" | "not_found" | "unavailable";

export interface SerpPositionInput {
  phrase: string;
  region: string;
  device: "desktop" | "mobile" | "tablet";
  engine: string;
  /** YYYY-MM-DD. */
  date: string;
  organicPosition: number | null;
  rankingUrl: string | null;
  ourUrls: readonly string[];
  serpFeatures: Record<string, unknown>;
  status: PositionStatus;
  depthChecked: number | null;
}

export interface SaveSerpPositionsInput {
  projectId: string;
  /** Имя набора, в который попадают фразы точечной проверки. */
  setName?: string;
  records: readonly SerpPositionInput[];
}

export interface SaveSerpPositionsResult {
  setId: string;
  saved: number;
  updated: number;
  /** Строки, не записанные из-за конфликта с канонической позицией TopVisor. */
  nonCanonical: number;
}

const DEFAULT_SET_NAME = "SERP spot";
const DISCOVERY_SET_NAME = "Competitors discovery";

async function ensureKeywordSet(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  projectId: string,
  name: string,
): Promise<string> {
  const existing = await tx
    .select({ id: keywordSets.id })
    .from(keywordSets)
    .where(and(eq(keywordSets.projectId, projectId), eq(keywordSets.name, name)))
    .limit(1);
  if (existing[0]) return existing[0].id;
  const rows = await tx
    .insert(keywordSets)
    .values({ projectId, name, source: "manual" })
    .returning({ id: keywordSets.id });
  const row = rows[0];
  if (!row) throw new Error("keyword_sets: вставка не вернула строку");
  return row.id;
}

async function ensureKeyword(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  setId: string,
  record: SerpPositionInput,
): Promise<string> {
  const existing = await tx
    .select({ id: keywords.id })
    .from(keywords)
    .where(
      and(
        eq(keywords.setId, setId),
        sql`md5(lower(${keywords.phrase})) = md5(lower(${record.phrase}))`,
        sql`coalesce(${keywords.region}, '') = ${record.region}`,
        sql`coalesce(${keywords.engine}, '') = ${record.engine}`,
      ),
    )
    .limit(1);
  if (existing[0]) return existing[0].id;

  const rows = await tx
    .insert(keywords)
    .values({
      setId,
      phrase: record.phrase,
      region: record.region,
      engine: record.engine,
      deviceDefault: record.device,
    })
    .returning({ id: keywords.id });
  const row = rows[0];
  if (!row) throw new Error("keywords: вставка не вернула строку");
  return row.id;
}

/**
 * Точечные позиции SERP → `positions` (source=serp).
 *
 * Каноническая строка (keyword, date, region, device, engine) одна. Если её уже
 * занял TopVisor, SERP-строка пишется неканонической: импорт остаётся главным,
 * а spot-проверка сохраняется как дополнительный факт.
 */
/**
 * TopVizor: импорт истории позиций в `positions` (source=topvisor, isCanonical).
 * Устаревшая canonical-строка тем же `(keyword, date, region, device, engine)` обновляется.
 */
export interface SaveTopvisorPositionsRow {
  phrase: string;
  group?: string | null;
  date: string;
  organicPosition: number | null;
  status: "found" | "not_found" | "unavailable";
}

export interface SaveTopvisorPositionsInput {
  projectId: string;
  setName?: string;
  region: string;
  device: "desktop" | "mobile" | "tablet";
  engine: string;
  rows: readonly SaveTopvisorPositionsRow[];
}

export async function saveTopvisorPositions(
  db: Database,
  input: SaveTopvisorPositionsInput,
): Promise<{ setId: string; saved: number; updated: number }> {
  return db.transaction(async (tx) => {
    const setId = await ensureKeywordSet(
      tx,
      input.projectId,
      input.setName ?? "TopVisor import",
    );
    let saved = 0;
    let updated = 0;
    for (const row of input.rows) {
      if (!row.date) continue;
      const keywordId = await ensureKeyword(tx, setId, {
        phrase: row.phrase,
        region: input.region,
        device: input.device,
        engine: input.engine,
        date: row.date,
        organicPosition: row.organicPosition,
        rankingUrl: null,
        ourUrls: [],
        serpFeatures: {},
        status: row.status,
        depthChecked: null,
      });
      const canonical = await tx
        .select({ id: positions.id, source: positions.source })
        .from(positions)
        .where(
          and(
            eq(positions.keywordId, keywordId),
            eq(positions.date, row.date),
            eq(positions.region, input.region),
            eq(positions.device, input.device),
            eq(positions.engine, input.engine),
            eq(positions.isCanonical, true),
          ),
        )
        .limit(1);
      const values = {
        organicPosition: row.organicPosition,
        rankingUrl: null,
        ourUrls: [],
        serpFeatures: {},
        source: "topvisor" as const,
        sourceRef: row.group ?? null,
        status: row.status,
        depthChecked: null,
      };
      if (canonical[0]) {
        await tx.update(positions).set(values).where(eq(positions.id, canonical[0].id));
        updated += 1;
      } else {
        await tx.insert(positions).values({
          keywordId,
          date: row.date,
          region: input.region,
          device: input.device,
          engine: input.engine,
          isCanonical: true,
          ...values,
        });
        saved += 1;
      }
    }
    return { setId, saved, updated };
  });
}

export async function saveSerpPositions(
  db: Database,
  input: SaveSerpPositionsInput,
): Promise<SaveSerpPositionsResult> {
  return db.transaction(async (tx) => {
    const setId = await ensureKeywordSet(tx, input.projectId, input.setName ?? DEFAULT_SET_NAME);
    let saved = 0;
    let updated = 0;
    let nonCanonical = 0;

    for (const record of input.records) {
      const keywordId = await ensureKeyword(tx, setId, record);
      const canonical = await tx
        .select({ id: positions.id, source: positions.source })
        .from(positions)
        .where(
          and(
            eq(positions.keywordId, keywordId),
            eq(positions.date, record.date),
            eq(positions.region, record.region),
            eq(positions.device, record.device),
            eq(positions.engine, record.engine),
            eq(positions.isCanonical, true),
          ),
        )
        .limit(1);

      const values = {
        keywordId,
        date: record.date,
        region: record.region,
        device: record.device,
        engine: record.engine,
        organicPosition: record.organicPosition,
        rankingUrl: record.rankingUrl,
        ourUrls: [...record.ourUrls],
        serpFeatures: record.serpFeatures,
        source: "serp",
        status: record.status,
        depthChecked: record.depthChecked,
      };

      const current = canonical[0];
      if (current && current.source === "topvisor") {
        await tx.insert(positions).values({ ...values, isCanonical: false });
        nonCanonical += 1;
        continue;
      }
      if (current) {
        await tx.update(positions).set(values).where(eq(positions.id, current.id));
        updated += 1;
        continue;
      }
      await tx.insert(positions).values({ ...values, isCanonical: true });
      saved += 1;
    }

    return { setId, saved, updated, nonCanonical };
  });
}

export interface CompetitorPositionInput {
  keywordId: string;
  competitorDomain: string;
  date: string;
  region: string;
  device: string;
  engine: string;
  position: number;
  url: string | null;
  source: "topvisor" | "serp";
  sourceRef?: string | null;
}

/** Позиции конкурентов: повторный сбор той же даты заменяет строку, а не дублирует. */
export async function saveCompetitorPositions(
  db: Database,
  records: readonly CompetitorPositionInput[],
): Promise<number> {
  if (records.length === 0) return 0;
  return db.transaction(async (tx) => {
    let inserted = 0;
    for (const record of records) {
      await tx
        .delete(competitorPositions)
        .where(
          and(
            eq(competitorPositions.keywordId, record.keywordId),
            eq(competitorPositions.competitorDomain, record.competitorDomain),
            eq(competitorPositions.date, record.date),
            eq(competitorPositions.region, record.region),
            eq(competitorPositions.device, record.device),
            eq(competitorPositions.engine, record.engine),
          ),
        );
      await tx.insert(competitorPositions).values({
        keywordId: record.keywordId,
        competitorDomain: record.competitorDomain,
        date: record.date,
        region: record.region,
        device: record.device,
        engine: record.engine,
        position: record.position,
        url: record.url,
        source: record.source,
        sourceRef: record.sourceRef ?? null,
      });
      inserted += 1;
    }
    return inserted;
  });
}

export type CompetitorCandidateSource =
  | "manual"
  | "serp_discovery"
  | "real_queries"
  | "topvisor"
  | "seed_crawl";

export interface CompetitorCandidateRecord {
  projectId: string;
  domain: string;
  source: CompetitorCandidateSource;
  queriesSeen: number;
  top3Count: number;
  top10Count: number;
  top50Count: number;
  weightedVisibility: number | null;
  sov: number | null;
  closeness: number | null;
  coVisibility: number | null;
  siteType: string | null;
  directCompetitor: boolean;
  runId: string | null;
}

/**
 * Кандидаты в конкуренты. Повторный discovery обновляет метрики, но НЕ трогает
 * `status`: кандидат становится tracked только действием человека (§F-T2-04).
 */
export async function upsertCompetitorCandidates(
  db: Database,
  records: readonly CompetitorCandidateRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  let written = 0;
  for (const record of records) {
    await db
      .insert(competitorCandidates)
      .values({
        projectId: record.projectId,
        domain: record.domain,
        source: record.source,
        queriesSeen: record.queriesSeen,
        top3Count: record.top3Count,
        top10Count: record.top10Count,
        top50Count: record.top50Count,
        weightedVisibility: record.weightedVisibility,
        sov: record.sov,
        closeness: record.closeness,
        coVisibility: record.coVisibility,
        siteType: record.siteType,
        directCompetitor: record.directCompetitor,
        runId: record.runId,
        status: "candidate",
      })
      .onConflictDoUpdate({
        target: [competitorCandidates.projectId, competitorCandidates.domain],
        set: {
          source: record.source,
          queriesSeen: record.queriesSeen,
          top3Count: record.top3Count,
          top10Count: record.top10Count,
          top50Count: record.top50Count,
          weightedVisibility: record.weightedVisibility,
          sov: record.sov,
          closeness: record.closeness,
          coVisibility: record.coVisibility,
          siteType: record.siteType,
          directCompetitor: record.directCompetitor,
          runId: record.runId,
          lastSeen: sql`now()`,
          // status намеренно не обновляется: no-auto-track.
        },
      });
    written += 1;
  }
  return written;
}

export interface TrackedKeywordRow {
  keywordId: string;
  phrase: string;
  region: string | null;
  engine: string | null;
  deviceDefault: string | null;
}

/** Фразы проекта для режима `tracked_keywords` (мониторинг/spot). */
export async function listTrackedKeywords(
  db: Database,
  projectId: string,
  limit = 1_000,
): Promise<TrackedKeywordRow[]> {
  return db
    .select({
      keywordId: keywords.id,
      phrase: keywords.phrase,
      region: keywords.region,
      engine: keywords.engine,
      deviceDefault: keywords.deviceDefault,
    })
    .from(keywords)
    .innerJoin(keywordSets, eq(keywords.setId, keywordSets.id))
    .where(eq(keywordSets.projectId, projectId))
    .orderBy(keywords.createdAt)
    .limit(limit);
}

/** Домен проекта: нужен, чтобы в режиме tracked_keywords понять «наши» URL. */
export async function getProjectDomain(
  db: Database,
  projectId: string,
): Promise<string | null> {
  const rows = await db
    .select({ domain: projects.domain })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.domain ?? null;
}

export interface DiscoveryPositionRecord {
  phrase: string;
  region: string;
  device: "desktop" | "mobile" | "tablet";
  engine: string;
  /** YYYY-MM-DD. */
  date: string;
  competitorDomain: string;
  position: number;
  url: string | null;
}

export interface SaveDiscoveryPositionsInput {
  projectId: string;
  setName?: string;
  records: readonly DiscoveryPositionRecord[];
}

/**
 * Позиции конкурентов из discovery → `competitor_positions` (source=serp).
 *
 * Ключ строки — `(keyword, domain, date, region, device, engine)`, поэтому
 * повторный discovery той же даты заменяет позицию, а не плодит дубли. Ключи
 * фраз создаются тем же путём, что и в `saveSerpPositions`: discovery не должен
 * требовать отдельного импорта семантики.
 */
export async function saveDiscoveryPositions(
  db: Database,
  input: SaveDiscoveryPositionsInput,
): Promise<{ setId: string; saved: number }> {
  return db.transaction(async (tx) => {
    const setId = await ensureKeywordSet(
      tx,
      input.projectId,
      input.setName ?? DISCOVERY_SET_NAME,
    );
    let saved = 0;
    for (const record of input.records) {
      const keywordId = await ensureKeyword(tx, setId, {
        phrase: record.phrase,
        region: record.region,
        device: record.device,
        engine: record.engine,
        date: record.date,
        organicPosition: record.position,
        rankingUrl: record.url,
        ourUrls: [],
        serpFeatures: {},
        status: "found",
        depthChecked: null,
      });
      await tx
        .delete(competitorPositions)
        .where(
          and(
            eq(competitorPositions.keywordId, keywordId),
            eq(competitorPositions.competitorDomain, record.competitorDomain),
            eq(competitorPositions.date, record.date),
            eq(competitorPositions.region, record.region),
            eq(competitorPositions.device, record.device),
            eq(competitorPositions.engine, record.engine),
          ),
        );
      await tx.insert(competitorPositions).values({
        keywordId,
        competitorDomain: record.competitorDomain,
        date: record.date,
        region: record.region,
        device: record.device,
        engine: record.engine,
        position: record.position,
        url: record.url,
        source: "serp",
      });
      saved += 1;
    }
    return { setId, saved };
  });
}

export interface ProjectCompetitorRow {
  domain: string;
  name: string | null;
  siteType: string | null;
}

/** Подтверждённые человеком конкуренты (§F-T2-04: кандидат → tracked только вручную). */
export async function listProjectCompetitors(
  db: Database,
  projectId: string,
): Promise<ProjectCompetitorRow[]> {
  return db
    .select({
      domain: projectCompetitors.domain,
      name: projectCompetitors.name,
      siteType: projectCompetitors.siteType,
    })
    .from(projectCompetitors)
    .where(eq(projectCompetitors.projectId, projectId))
    .orderBy(projectCompetitors.domain);
}

export interface SaveCompetitorSnapshotInput {
  projectId: string;
  date: string;
  region: string | null;
  device: string | null;
  data: Record<string, unknown>;
  trackedSetHash: string | null;
}

/** Снимок видимости на дату: `tracked_set_hash` позволяет сравнивать только сопоставимые наборы. */
export async function saveCompetitorSnapshot(
  db: Database,
  input: SaveCompetitorSnapshotInput,
): Promise<string> {
  const rows = await db
    .insert(competitorSnapshots)
    .values({
      projectId: input.projectId,
      date: input.date,
      region: input.region,
      device: input.device,
      data: input.data,
      trackedSetHash: input.trackedSetHash,
    })
    .returning({ id: competitorSnapshots.id });
  const row = rows[0];
  if (!row) throw new Error("competitor_snapshots: вставка не вернула строку");
  return row.id;
}

export interface SerpAiCoverage {
  /** Сколько уникальных запросов проверено в окне. */
  queriesChecked: number;
  /** Из них хотя бы с одной AI-фичей (AI Overview / AI Mode / Алиса). */
  queriesWithAi: number;
  /** Доля `[0;1]`; `null`, когда данных нет (пустой кэш ≠ 0%). */
  share: number | null;
  byFeature: { aiOverview: number; aiMode: number; alice: number };
}

/**
 * AI-видимость проекта: какая доля запросов отдаёт выдачу с AI-блоками (§ ai-serp-visibility).
 *
 * Считается по кэшу SERP: на уникальную связку `(engine, query, region, device)` берётся
 * последняя выдача окна, поэтому перевалка одного и того же запроса не завышает знаменатель.
 * `project_id` — биндинг (привязка к проекту), запрос всегда в границах проекта.
 */
export async function getSerpAiCoverage(
  db: Database,
  workspaceId: string,
  projectId: string,
  opts?: { days?: number },
): Promise<SerpAiCoverage> {
  const owner = await getProjectWorkspaceId(db, projectId);
  if (!owner || owner !== workspaceId) {
    throw new NotFoundError(`Проект не найден: ${projectId}`);
  }

  const days = opts?.days ?? 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const flag = (name: string) => sql`coalesce((serp_features ->> ${name})::boolean, false)`;
  const result = await db.execute(sql`
    WITH latest AS (
      SELECT DISTINCT ON (engine, query, region, device) serp_features
      FROM serp_cache
      WHERE project_id = ${projectId} AND fetched_at >= ${since}
      ORDER BY engine, query, region, device, fetched_at DESC
    )
    SELECT
      count(*)::int AS queries_checked,
      count(*) FILTER (
        WHERE ${flag("aiOverview")} OR ${flag("aiMode")} OR ${flag("alice")}
      )::int AS queries_with_ai,
      count(*) FILTER (WHERE ${flag("aiOverview")})::int AS ai_overview,
      count(*) FILTER (WHERE ${flag("aiMode")})::int AS ai_mode,
      count(*) FILTER (WHERE ${flag("alice")})::int AS alice
    FROM latest
  `);
  const row = (result.rows as Array<Record<string, unknown>>)[0];
  const queriesChecked = readCount(row?.queries_checked);
  const queriesWithAi = readCount(row?.queries_with_ai);
  return {
    queriesChecked,
    queriesWithAi,
    // Пустой кэш — это «нет данных», а не «AI не показывается» (§28: без симуляции).
    share:
      queriesChecked > 0 ? Math.round((queriesWithAi / queriesChecked) * 1000) / 1000 : null,
    byFeature: {
      aiOverview: readCount(row?.ai_overview),
      aiMode: readCount(row?.ai_mode),
      alice: readCount(row?.alice),
    },
  };
}

function readCount(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}
