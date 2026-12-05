import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  domainFacts,
  filterChecks,
  indexChecks,
  mirrorsCache,
  subdomainsCache,
  trafficDaily,
  webmasterDaily,
} from "../schema/index";
import type { Database } from "../client";

/**
 * F-T1-18 / F-T2-20: реальные дневные срезы трафика. Источник и канал —
 * часть уникального ключа, поэтому повторная синхронизация обновляет строку,
 * а не плодит дубликаты.
 */
export interface TrafficDailyRecord {
  projectId: string;
  date: string;
  source: "metrika" | "gsc";
  channel?: string;
  sessions: number;
  users: number;
  bounceRate?: number | null;
  avgDuration?: number | null;
  depth?: number | null;
  goals?: Record<string, number>;
}

export async function saveTrafficDaily(
  db: Database,
  rows: readonly TrafficDailyRecord[],
): Promise<number> {
  for (let offset = 0; offset < rows.length; offset += 500) {
    const chunk = rows.slice(offset, offset + 500);
    await db
      .insert(trafficDaily)
      .values(
        chunk.map((row) => ({
          projectId: row.projectId,
          date: row.date,
          source: row.source,
          channel: row.channel ?? "all",
          sessions: row.sessions,
          users: row.users,
          ...(row.bounceRate !== undefined ? { bounceRate: row.bounceRate } : {}),
          ...(row.avgDuration !== undefined ? { avgDuration: row.avgDuration } : {}),
          ...(row.depth !== undefined ? { depth: row.depth } : {}),
          ...(row.goals !== undefined ? { goals: row.goals } : {}),
        })),
      )
      .onConflictDoUpdate({
        target: [trafficDaily.projectId, trafficDaily.date, trafficDaily.source, trafficDaily.channel],
        set: {
          sessions: sql`excluded.sessions`,
          users: sql`excluded.users`,
          bounceRate: sql`excluded.bounce_rate`,
          avgDuration: sql`excluded.avg_duration`,
          depth: sql`excluded.depth`,
          goals: sql`excluded.goals`,
        },
      });
  }
  return rows.length;
}

/**
 * F-T2-05: `index_checks` (§5.5). Строка — результат одной проверки URL:
 * источник (`gsc_inspection` | `webmaster` | `serp_site`) и статус
 * (`indexed` | `not_indexed` | `unknown`). Approximate-пометка живёт в отчёте
 * `manifest.indexCheck`, а не в таблице: схема §5.5 её не предусматривает.
 */

export type IndexCheckSource = "gsc_inspection" | "webmaster" | "serp_site";
export type IndexCheckStatus = "indexed" | "not_indexed" | "unknown";

export interface IndexCheckRecord {
  projectId: string;
  url: string;
  source: IndexCheckSource;
  status: IndexCheckStatus;
  checkedAt?: Date;
  evidenceRef?: string | null;
}

export interface IndexCheckRow {
  url: string;
  source: IndexCheckSource;
  status: IndexCheckStatus;
  checkedAt: Date;
  evidenceRef: string | null;
}

/** Вставка результатов проверки; append-only, история сохраняется. */
export async function saveIndexChecks(
  db: Database,
  records: readonly IndexCheckRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db.insert(indexChecks).values(
    records.map((record) => ({
      projectId: record.projectId,
      url: record.url,
      source: record.source,
      status: record.status,
      ...(record.checkedAt ? { checkedAt: record.checkedAt } : {}),
      evidenceRef: record.evidenceRef ?? null,
    })),
  );
  return records.length;
}

/** Последняя проверка по каждому URL проекта (для отчёта/UI). */
export async function listLatestIndexChecks(
  db: Database,
  projectId: string,
  urls?: readonly string[],
): Promise<IndexCheckRow[]> {
  const where =
    urls && urls.length > 0
      ? and(eq(indexChecks.projectId, projectId), inArray(indexChecks.url, [...urls]))
      : eq(indexChecks.projectId, projectId);
  const rows = await db
    .select({
      url: indexChecks.url,
      source: indexChecks.source,
      status: indexChecks.status,
      checkedAt: indexChecks.checkedAt,
      evidenceRef: indexChecks.evidenceRef,
    })
    .from(indexChecks)
    .where(where)
    .orderBy(desc(indexChecks.checkedAt));

  const seen = new Set<string>();
  const latest: IndexCheckRow[] = [];
  for (const row of rows) {
    if (seen.has(row.url)) continue;
    seen.add(row.url);
    latest.push({
      url: row.url,
      source: row.source as IndexCheckSource,
      status: row.status as IndexCheckStatus,
      checkedAt: row.checkedAt,
      evidenceRef: row.evidenceRef,
    });
  }
  return latest;
}

/**
 * F-T2-06: `domain_facts` (§5.5) — одна строка на домен, upsert.
 *
 * `null` не затирает уже известное значение: если прогон не смог получить ИКС,
 * SSL или whois, прежний факт остаётся, а не превращается в «н/д» навсегда.
 * `checkedAt` обновляется всегда — по нему видно, когда домен проверяли.
 */
export interface DomainFactRecord {
  domain: string;
  iks?: number | null;
  iksCheckedAt?: Date | null;
  ssl?: boolean | null;
  whoisCreated?: Date | null;
  firstIndexedHint?: Date | null;
  checkedAt?: Date;
}

export async function saveDomainFacts(
  db: Database,
  records: readonly DomainFactRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  const checkedAt = new Date();
  await db
    .insert(domainFacts)
    .values(
      records.map((record) => ({
        domain: record.domain,
        iks: record.iks ?? null,
        iksCheckedAt: record.iksCheckedAt ?? null,
        ssl: record.ssl ?? null,
        whoisCreated: record.whoisCreated ?? null,
        firstIndexedHint: record.firstIndexedHint ?? null,
        checkedAt: record.checkedAt ?? checkedAt,
      })),
    )
    .onConflictDoUpdate({
      target: domainFacts.domain,
      set: {
        iks: sql`coalesce(excluded.iks, ${domainFacts.iks})`,
        iksCheckedAt: sql`coalesce(excluded.iks_checked_at, ${domainFacts.iksCheckedAt})`,
        ssl: sql`coalesce(excluded.ssl, ${domainFacts.ssl})`,
        whoisCreated: sql`coalesce(excluded.whois_created, ${domainFacts.whoisCreated})`,
        firstIndexedHint: sql`coalesce(excluded.first_indexed_hint, ${domainFacts.firstIndexedHint})`,
        checkedAt: sql`excluded.checked_at`,
      },
    });
  return records.length;
}

export interface DomainFactRow {
  domain: string;
  iks: number | null;
  iksCheckedAt: Date | null;
  ssl: boolean | null;
  whoisCreated: Date | null;
  firstIndexedHint: Date | null;
  checkedAt: Date;
}

/** Факты по доменам (для отчёта/UI); без списка — все известные. */
export async function listDomainFacts(
  db: Database,
  domains?: readonly string[],
): Promise<DomainFactRow[]> {
  const where =
    domains && domains.length > 0 ? inArray(domainFacts.domain, [...domains]) : undefined;
  const query = db.select().from(domainFacts);
  const rows = where ? await query.where(where) : await query;
  return rows.map((row) => ({
    domain: row.domain,
    iks: row.iks,
    iksCheckedAt: row.iksCheckedAt,
    ssl: row.ssl,
    whoisCreated: row.whoisCreated,
    firstIndexedHint: row.firstIndexedHint,
    checkedAt: row.checkedAt,
  }));
}

/** F-T2-06: `mirrors_cache` — варианты домена и главное зеркало. */
export interface DomainMirrorsRecord {
  domain: string;
  variants: readonly string[];
  mainMirror: string | null;
  checkedAt?: Date;
}

export async function saveDomainMirrors(
  db: Database,
  record: DomainMirrorsRecord,
): Promise<void> {
  const checkedAt = record.checkedAt ?? new Date();
  await db
    .insert(mirrorsCache)
    .values({
      domain: record.domain,
      variants: [...record.variants],
      mainMirror: record.mainMirror,
      checkedAt,
    })
    .onConflictDoUpdate({
      target: mirrorsCache.domain,
      set: {
        variants: sql`excluded.variants`,
        mainMirror: sql`excluded.main_mirror`,
        checkedAt: sql`excluded.checked_at`,
      },
    });
}

/** F-T2-15: `subdomains_cache` — поддомены из CT-логов с результатом DNS. */
export interface SubdomainRecord {
  domain: string;
  subdomain: string;
  source: string;
  resolved: boolean | null;
  indexed: boolean | null;
  checkedAt?: Date;
}

export interface SubdomainRow {
  domain: string;
  subdomain: string;
  source: string;
  resolved: boolean | null;
  indexed: boolean | null;
  checkedAt: Date;
}

/** Upsert по (domain, subdomain): повторный прогон обновляет DNS-статус. */
export async function saveSubdomains(
  db: Database,
  records: readonly SubdomainRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db
    .insert(subdomainsCache)
    .values(
      records.map((record) => ({
        domain: record.domain,
        subdomain: record.subdomain,
        source: record.source,
        resolved: record.resolved,
        indexed: record.indexed,
        checkedAt: record.checkedAt ?? new Date(),
      })),
    )
    .onConflictDoUpdate({
      target: [subdomainsCache.domain, subdomainsCache.subdomain],
      set: {
        source: sql`excluded.source`,
        resolved: sql`excluded.resolved`,
        indexed: sql`excluded.indexed`,
        checkedAt: sql`excluded.checked_at`,
      },
    });
  return records.length;
}

/** F-T2-15: поддомены домена из кэша (свежесть проверяет вызывающий). */
export async function listSubdomains(
  db: Database,
  domain: string,
): Promise<SubdomainRow[]> {
  const rows = await db
    .select({
      domain: subdomainsCache.domain,
      subdomain: subdomainsCache.subdomain,
      source: subdomainsCache.source,
      resolved: subdomainsCache.resolved,
      indexed: subdomainsCache.indexed,
      checkedAt: subdomainsCache.checkedAt,
    })
    .from(subdomainsCache)
    .where(eq(subdomainsCache.domain, domain))
    .orderBy(subdomainsCache.subdomain);
  return rows;
}

/**
 * F-T2-17 §17.4: дневная история трафика за окно.
 * `channel` не фильтруем: вызывающий суммирует `sessions` по дате, а
 * уникальность в схеме задана на (project, date, source, channel).
 */
export interface TrafficDailyRow {
  date: string;
  source: string;
  channel: string;
  sessions: number;
  users: number;
  goals: Record<string, number>;
}

export interface TrafficDailyQuery {
  /** `YYYY-MM-DD` включительно. */
  from: string;
  /** `YYYY-MM-DD` включительно. */
  to: string;
  source?: "metrika" | "gsc";
}

export async function listTrafficDaily(
  db: Database,
  projectId: string,
  query: TrafficDailyQuery,
): Promise<TrafficDailyRow[]> {
  const filters = [
    eq(trafficDaily.projectId, projectId),
    gte(trafficDaily.date, query.from),
    lte(trafficDaily.date, query.to),
  ];
  if (query.source) filters.push(eq(trafficDaily.source, query.source));
  return db
    .select({
      date: trafficDaily.date,
      source: trafficDaily.source,
      channel: trafficDaily.channel,
      sessions: trafficDaily.sessions,
      users: trafficDaily.users,
      goals: trafficDaily.goals,
    })
    .from(trafficDaily)
    .where(and(...filters))
    .orderBy(trafficDaily.date);
}

/** F-T1-07: upsert дневных поисковых срезов Вебмастера по (project_id,date). */
export interface WebmasterDailyRecord {
  projectId: string;
  date: string;
  impressions: number;
  clicks: number;
  ctr?: number | null;
  avgPosition?: number | null;
  indexedPages?: number | null;
  crawlErrors?: Record<string, unknown>;
}

export async function saveWebmasterDaily(db: Database, rows: readonly WebmasterDailyRecord[]): Promise<number> {
  if (rows.length === 0) return 0;
  for (let offset = 0; offset < rows.length; offset += 500) {
    const chunk = rows.slice(offset, offset + 500);
    await db.insert(webmasterDaily).values(chunk.map((row) => ({
      projectId: row.projectId,
      date: row.date,
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.ctr ?? null,
      avgPosition: row.avgPosition ?? null,
      indexedPages: row.indexedPages ?? null,
      crawlErrors: row.crawlErrors ?? {},
    }))).onConflictDoUpdate({
      target: [webmasterDaily.projectId, webmasterDaily.date],
      set: { impressions: sql`excluded.impressions`, clicks: sql`excluded.clicks`, ctr: sql`excluded.ctr`, avgPosition: sql`excluded.avg_position`, indexedPages: sql`excluded.indexed_pages`, crawlErrors: sql`excluded.crawl_errors` },
    });
  }
  return rows.length;
}

/** F-T2-17 §17.4: дневные показы Вебмастера за окно. */
export interface WebmasterDailyRow {
  date: string;
  impressions: number;
  clicks: number;
  /** Средняя позиция в выдаче; null — Вебмастер не вернул. */
  avgPosition?: number | null;
}

export async function listWebmasterDaily(
  db: Database,
  projectId: string,
  query: { from: string; to: string },
): Promise<WebmasterDailyRow[]> {
  return db
    .select({
      date: webmasterDaily.date,
      impressions: webmasterDaily.impressions,
      clicks: webmasterDaily.clicks,
      avgPosition: webmasterDaily.avgPosition,
    })
    .from(webmasterDaily)
    .where(
      and(
        eq(webmasterDaily.projectId, projectId),
        gte(webmasterDaily.date, query.from),
        lte(webmasterDaily.date, query.to),
      ),
    )
    .orderBy(webmasterDaily.date);
}

/**
 * F-T2-17: `filter_checks` (§5.5) — append-only панель признаков.
 * `confidence` хранится в процентах 0..100 (numeric(5,2)), как и показывается
 * в вердикте; в core уверенность нормирована к 0..1.
 */
export interface FilterCheckRecord {
  projectId: string;
  url: string | null;
  signals: Record<string, unknown>;
  verdict: string;
  confidence: number;
  baseline: Record<string, unknown>;
  checkedAt?: Date;
}

export interface FilterCheckRow {
  id: string;
  projectId: string;
  url: string | null;
  signals: Record<string, unknown>;
  verdict: string;
  confidence: number;
  baseline: Record<string, unknown>;
  checkedAt: Date;
}

export async function saveFilterChecks(
  db: Database,
  records: readonly FilterCheckRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  await db.insert(filterChecks).values(
    records.map((record) => ({
      projectId: record.projectId,
      url: record.url,
      signals: record.signals,
      verdict: record.verdict,
      confidence: record.confidence,
      baseline: record.baseline,
      ...(record.checkedAt ? { checkedAt: record.checkedAt } : {}),
    })),
  );
  return records.length;
}

export interface ListFilterChecksQuery {
  urls?: readonly string[];
  since?: Date;
}

/** История проверок проекта, свежие сверху (для дедупа 7 дней и UI). */
export async function listFilterChecks(
  db: Database,
  projectId: string,
  query: ListFilterChecksQuery = {},
): Promise<FilterCheckRow[]> {
  const filters = [eq(filterChecks.projectId, projectId)];
  if (query.since) filters.push(gte(filterChecks.checkedAt, query.since));
  if (query.urls && query.urls.length > 0) {
    filters.push(inArray(filterChecks.url, [...query.urls]));
  }
  return db
    .select({
      id: filterChecks.id,
      projectId: filterChecks.projectId,
      url: filterChecks.url,
      signals: filterChecks.signals,
      verdict: filterChecks.verdict,
      confidence: filterChecks.confidence,
      baseline: filterChecks.baseline,
      checkedAt: filterChecks.checkedAt,
    })
    .from(filterChecks)
    .where(and(...filters))
    .orderBy(desc(filterChecks.checkedAt));
}
