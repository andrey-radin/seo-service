import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { chunkArray } from "@seo/shared";
import type { Database } from "../client";
import { crawlLinks, crawlPages, evidenceObjects, findings, reports, runs, scores } from "../schema/index";

/**
 * Персистентность краула и результатов аудита (§5.3, §17.22).
 *
 * Повторная попытка unit-джобы не должна дублировать строки: вызывающий
 * передаёт набор rule_id, и запись идёт в режиме replace.
 */

const INSERT_CHUNK = 500;

export interface CrawlPageRecord {
  url: string;
  finalUrl?: string | null;
  status?: number | null;
  depth?: number;
  rendered?: boolean;
  evidenceRef?: string | null;
  meta?: Record<string, unknown>;
}

export async function insertCrawlPage(
  db: Database,
  runId: string,
  page: CrawlPageRecord,
): Promise<string> {
  const inserted = await db
    .insert(crawlPages)
    .values({
      runId,
      url: page.url,
      finalUrl: page.finalUrl ?? null,
      status: page.status ?? null,
      depth: page.depth ?? 0,
      rendered: page.rendered ?? false,
      evidenceRef: page.evidenceRef ?? null,
      meta: page.meta ?? {},
    })
    .returning({ id: crawlPages.id });
  return inserted[0]!.id;
}

export interface CrawlLinkRecord {
  src: string;
  dst: string;
  anchor?: string | null;
  rel?: string | null;
  internal?: boolean;
}

export async function insertCrawlLinks(
  db: Database,
  runId: string,
  links: readonly CrawlLinkRecord[],
): Promise<number> {
  if (links.length === 0) return 0;
  for (const chunk of chunkArray(links, INSERT_CHUNK)) {
    await db.insert(crawlLinks).values(
      chunk.map((link) => ({
        runId,
        src: link.src,
        dst: link.dst,
        anchor: link.anchor ?? null,
        rel: link.rel ?? null,
        internal: link.internal ?? true,
      })),
    );
  }
  return links.length;
}

export interface FindingRecord {
  ruleId: string;
  severity: "info" | "warning" | "critical";
  url?: string | null;
  evidenceRefs?: string[];
  data?: Record<string, unknown>;
}

export interface ScoreRecord {
  kind: "seo" | "geo" | "aeo" | "a11y" | "perf" | "neuro" | "text" | "optimization";
  scope: "site" | "page" | "prompt_set";
  url?: string | null;
  value: number;
  breakdown?: Record<string, unknown>;
  scoringVersion: string;
}

/**
 * Очистка результатов предыдущей попытки того же run: страницы, ссылки,
 * findings перечисленных правил и SEO-скор.
 *
 * Вместе со строками снимаются ссылки на evidence (§7.2): иначе перекраул
 * навсегда оставлял бы refcount больше нуля и GC не смог бы удалить объект.
 */
export async function clearCrawlResults(
  db: Database,
  runId: string,
  ruleIds: readonly string[],
): Promise<void> {
  const refs = await collectEvidenceRefs(db, runId, ruleIds);
  await db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx.delete(crawlLinks).where(eq(crawlLinks.runId, runId));
    await tx.delete(crawlPages).where(eq(crawlPages.runId, runId));
    if (ruleIds.length > 0) {
      await tx
        .delete(findings)
        .where(and(eq(findings.runId, runId), inArray(findings.ruleId, [...ruleIds])));
    }
    await tx
      .delete(scores)
      .where(and(eq(scores.runId, runId), eq(scores.kind, "seo")));
    if (refs.length > 0) {
      for (const chunk of chunkArray(refs, INSERT_CHUNK)) {
        await tx
          .update(evidenceObjects)
          .set({ refcount: sql`greatest(${evidenceObjects.refcount} - 1, 0)` })
          .where(inArray(evidenceObjects.sha256, chunk));
      }
    }
  });
}

/** Уникальные sha256, на которые ссылаются страницы и findings этого run-а. */
async function collectEvidenceRefs(
  db: Database,
  runId: string,
  ruleIds: readonly string[],
): Promise<string[]> {
  const pageRows = await db
    .select({ sha: crawlPages.evidenceRef })
    .from(crawlPages)
    .where(eq(crawlPages.runId, runId));
  const findingRows =
    ruleIds.length > 0
      ? await db
          .select({ refs: findings.evidenceRefs })
          .from(findings)
          .where(and(eq(findings.runId, runId), inArray(findings.ruleId, [...ruleIds])))
      : [];
  const shas = new Set<string>();
  for (const row of pageRows) {
    if (row.sha) shas.add(row.sha);
  }
  for (const row of findingRows) {
    for (const sha of row.refs ?? []) {
      if (sha) shas.add(sha);
    }
  }
  return [...shas];
}

export async function replaceFindings(
  db: Database,
  runId: string,
  ruleIds: readonly string[],
  entries: readonly FindingRecord[],
): Promise<number> {
  await db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    if (ruleIds.length > 0) {
      await tx
        .delete(findings)
        .where(and(eq(findings.runId, runId), inArray(findings.ruleId, [...ruleIds])));
    }
    for (const chunk of chunkArray(entries, INSERT_CHUNK)) {
      await tx.insert(findings).values(
        chunk.map((entry) => ({
          runId,
          ruleId: entry.ruleId,
          severity: entry.severity,
          url: entry.url ?? null,
          evidenceRefs: entry.evidenceRefs ?? [],
          data: entry.data ?? {},
        })),
      );
    }
  });
  return entries.length;
}

export async function replaceScore(
  db: Database,
  runId: string,
  score: ScoreRecord,
): Promise<string> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx
      .delete(scores)
      .where(and(eq(scores.runId, runId), eq(scores.kind, score.kind)));
    const inserted = await tx
      .insert(scores)
      .values({
        runId,
        kind: score.kind,
        scope: score.scope,
        url: score.url ?? null,
        value: score.value,
        breakdown: score.breakdown ?? {},
        scoringVersion: score.scoringVersion,
      })
      .returning({ id: scores.id });
    return inserted[0]!.id;
  });
}

/**
 * Перезапись per-page скоров одного kind (F-T2-11: `optimization`, scope=page).
 * `replaceScore` удаляет все строки kind-а, поэтому для набора страниц нужен
 * отдельный метод: иначе остался бы скор только последней страницы.
 */
export async function replacePageScores(
  db: Database,
  runId: string,
  kind: ScoreRecord["kind"],
  records: readonly ScoreRecord[],
): Promise<number> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx
      .delete(scores)
      .where(and(eq(scores.runId, runId), eq(scores.kind, kind), eq(scores.scope, "page")));
    if (records.length === 0) return 0;
    for (const chunk of chunkArray(records, INSERT_CHUNK)) {
      await tx.insert(scores).values(
        chunk.map((record) => ({
          runId,
          kind: record.kind,
          scope: record.scope,
          url: record.url ?? null,
          value: record.value,
          breakdown: record.breakdown ?? {},
          scoringVersion: record.scoringVersion,
        })),
      );
    }
    return records.length;
  });
}

export interface CrawlPageRow {  id: string;
  url: string;
  finalUrl: string | null;
  status: number | null;
  depth: number;
  rendered: boolean;
  /** §7.2: sha256 evidence-объекта страницы в CAS. */
  evidenceRef: string | null;
  meta: Record<string, unknown>;
}

export async function countCrawlLinks(db: Database, runId: string): Promise<number> {
  const rows = await db
    .select({ value: count() })
    .from(crawlLinks)
    .where(eq(crawlLinks.runId, runId));
  return Number(rows[0]?.value ?? 0);
}

export async function listCrawlPages(
  db: Database,
  runId: string,
  limit = 10_000,
): Promise<CrawlPageRow[]> {
  return db
    .select({
      id: crawlPages.id,
      url: crawlPages.url,
      finalUrl: crawlPages.finalUrl,
      status: crawlPages.status,
      depth: crawlPages.depth,
      rendered: crawlPages.rendered,
      evidenceRef: crawlPages.evidenceRef,
      meta: crawlPages.meta,
    })
    .from(crawlPages)
    .where(eq(crawlPages.runId, runId))
    .orderBy(asc(crawlPages.depth), asc(crawlPages.url))
    .limit(limit);
}

/** id последнего прогона проекта, в котором есть crawl_pages (для semantic_similarity без явного runId). */
export async function latestRunIdWithCrawlPages(
  db: Database,
  projectId: string,
): Promise<string | null> {
  const rows = await db
    .select({ runId: crawlPages.runId })
    .from(crawlPages)
    .innerJoin(runs, eq(runs.id, crawlPages.runId))
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(crawlPages.createdAt))
    .limit(1);
  return rows[0]?.runId ?? null;
}

export interface FindingRow {
  id: string;
  ruleId: string;
  severity: string;
  url: string | null;
  /** §7.2: sha256 evidence-объектов, на которых построена находка. */
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

/** Счётчики для обзора. Одна страница может иметь находки разной важности. */
export function listFindingGroups(db: Database, runId: string) {
  const totals = (severity: string) => sql<number>`count(*) filter (where ${findings.severity} = ${severity})`.mapWith(Number);
  const pages = (severity?: string) => sql<number>`count(distinct nullif(${findings.url}, ''))
    ${severity ? sql`filter (where ${findings.severity} = ${severity})` : sql``}`.mapWith(Number);
  return db.select({
    ruleId: findings.ruleId,
    pages: pages(),
    critical: totals("critical").as("critical"), warning: totals("warning").as("warning"), info: totals("info").as("info"),
    criticalPages: pages("critical").as("critical_pages"),
    warningPages: pages("warning").as("warning_pages"),
    infoPages: pages("info").as("info_pages"),
  }).from(findings).where(eq(findings.runId, runId)).groupBy(findings.ruleId);
}

export async function listFindingUrls(
  db: Database, projectId: string, runId: string, ruleId: string, severity: string, offset: number,
) {
  const rows = await db.selectDistinct({ url: findings.url }).from(findings)
    .innerJoin(runs, eq(runs.id, findings.runId))
    .where(and(eq(runs.projectId, projectId), eq(findings.runId, runId), eq(findings.ruleId, ruleId),
      severity === "all" ? undefined : eq(findings.severity, severity), sql`${findings.url} <> ''`))
    .orderBy(asc(findings.url)).limit(20).offset(offset);
  return rows.map((row) => row.url!);
}

export async function listFindings(db: Database, runId: string): Promise<FindingRow[]> {
  return db
    .select({
      id: findings.id,
      ruleId: findings.ruleId,
      severity: findings.severity,
      url: findings.url,
      evidenceRefs: findings.evidenceRefs,
      data: findings.data,
    })
    .from(findings)
    .where(eq(findings.runId, runId))
    .orderBy(asc(findings.ruleId), asc(findings.url));
}

export interface ScoreRow {
  kind: string;
  scope: string;
  url: string | null;
  value: number;
  breakdown: Record<string, unknown>;
  scoringVersion: string;
}

export async function getScore(
  db: Database,
  runId: string,
  kind: ScoreRecord["kind"] = "seo",
): Promise<ScoreRow | null> {
  const rows = await db
    .select({
      kind: scores.kind,
      scope: scores.scope,
      url: scores.url,
      value: scores.value,
      breakdown: scores.breakdown,
      scoringVersion: scores.scoringVersion,
    })
    .from(scores)
    .where(and(eq(scores.runId, runId), eq(scores.kind, kind)))
    .orderBy(desc(scores.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

export interface ReportRecord {
  template: string;
  format: "docx" | "xlsx" | "csv" | "pdf" | "zip";
  path: string | null;
  evidenceComplete?: boolean;
}

export async function replaceReport(
  db: Database,
  runId: string,
  report: ReportRecord,
): Promise<string> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx
      .delete(reports)
      .where(and(eq(reports.runId, runId), eq(reports.template, report.template)));
    const inserted = await tx
      .insert(reports)
      .values({
        runId,
        template: report.template,
        format: report.format,
        path: report.path,
        evidenceComplete: report.evidenceComplete ?? false,
      })
      .returning({ id: reports.id });
    return inserted[0]!.id;
  });
}

export interface ReportRow {
  id: string;
  template: string;
  format: string;
  path: string | null;
  evidenceComplete: boolean;
}

export async function listReports(db: Database, runId: string): Promise<ReportRow[]> {
  return db
    .select({
      id: reports.id,
      template: reports.template,
      format: reports.format,
      path: reports.path,
      evidenceComplete: reports.evidenceComplete,
    })
    .from(reports)
    .where(eq(reports.runId, runId))
    .orderBy(asc(reports.createdAt));
}

/** Отчёт по id с проектом его запуска — для скачивания файла (проверка доступа). */
export async function getReportWithProject(
  db: Database,
  reportId: string,
): Promise<ReportRow & { runId: string; projectId: string | null } | null> {
  const rows = await db
    .select({
      id: reports.id,
      template: reports.template,
      format: reports.format,
      path: reports.path,
      evidenceComplete: reports.evidenceComplete,
      runId: reports.runId,
      projectId: runs.projectId,
    })
    .from(reports)
    .innerJoin(runs, eq(reports.runId, runs.id))
    .where(eq(reports.id, reportId))
    .limit(1);
  return rows[0] ?? null;
}
