import { and, desc, eq, inArray } from "drizzle-orm";
import { indexChecks } from "../schema/index";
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
