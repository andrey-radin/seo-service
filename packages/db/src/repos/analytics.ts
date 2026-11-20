import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { domainFacts, indexChecks, mirrorsCache, subdomainsCache } from "../schema/index";
import type { Database } from "../client";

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
