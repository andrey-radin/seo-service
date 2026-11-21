import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  clusterItems,
  clusters,
  findings,
  keywordSets,
  keywords,
  reports,
  runs,
  scores,
} from "../schema/index";

/**
 * Чтение «обзорных» данных проекта для страницы `/projects/[projectId]` (UI-03).
 * Записи сюда не идут: только агрегаты, которые нужны одной странице, чтобы не
 * тянуть в web десяток прямых SQL-запросов.
 */

export interface ProjectRunRow {
  id: string;
  kind: string;
  toolId: string | null;
  status: string;
  creditsUsed: number;
  createdAt: Date;
  finishedAt: Date | null;
  degradations: string[];
}

/** Колонки запуска, которые нужны странице проекта (в т.ч. в join'ах). */
const RUN_COLUMNS = {
  id: runs.id,
  kind: runs.kind,
  toolId: runs.toolId,
  status: runs.status,
  creditsUsed: runs.creditsUsed,
  createdAt: runs.createdAt,
  finishedAt: runs.finishedAt,
  degradations: runs.degradations,
};

export async function listProjectRuns(
  db: Database,
  projectId: string,
  limit = 20,
): Promise<ProjectRunRow[]> {
  return db
    .select(RUN_COLUMNS)
    .from(runs)
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(runs.createdAt))
    .limit(limit);
}

export interface ProjectKeywordSetRow {
  id: string;
  name: string;
  source: string;
  createdAt: Date;
  keywordCount: number;
}

export async function listProjectKeywordSets(
  db: Database,
  projectId: string,
): Promise<ProjectKeywordSetRow[]> {
  return db
    .select({
      id: keywordSets.id,
      name: keywordSets.name,
      source: keywordSets.source,
      createdAt: keywordSets.createdAt,
      keywordCount: sql<number>`count(${keywords.id})::int`,
    })
    .from(keywordSets)
    .leftJoin(keywords, eq(keywords.setId, keywordSets.id))
    .where(eq(keywordSets.projectId, projectId))
    .groupBy(keywordSets.id)
    .orderBy(desc(keywordSets.createdAt));
}

export interface ProjectClusterRow {
  id: string;
  method: string;
  status: string;
  threshold: number | null;
  createdAt: Date;
  itemCount: number;
}

export async function listProjectClusters(
  db: Database,
  projectId: string,
  limit = 10,
): Promise<ProjectClusterRow[]> {
  return db
    .select({
      id: clusters.id,
      method: clusters.method,
      status: clusters.status,
      threshold: clusters.threshold,
      createdAt: clusters.createdAt,
      itemCount: sql<number>`count(${clusterItems.id})::int`,
    })
    .from(clusters)
    .leftJoin(clusterItems, eq(clusterItems.clusterId, clusters.id))
    .where(eq(clusters.projectId, projectId))
    .groupBy(clusters.id)
    .orderBy(desc(clusters.createdAt))
    .limit(limit);
}

export interface RunScoreRow {
  kind: string;
  scope: string;
  url: string | null;
  value: number;
  scoringVersion: string;
}

/** Все оценки одного запуска (seo/geo/aeo/…): на странице проекта — плитки. */
export async function listRunScores(db: Database, runId: string): Promise<RunScoreRow[]> {
  return db
    .select({
      kind: scores.kind,
      scope: scores.scope,
      url: scores.url,
      value: scores.value,
      scoringVersion: scores.scoringVersion,
    })
    .from(scores)
    .where(eq(scores.runId, runId))
    .orderBy(scores.kind);
}

export interface ProjectReportRow {
  id: string;
  runId: string;
  template: string;
  format: string;
  path: string | null;
  evidenceComplete: boolean;
  createdAt: Date;
}

export async function listProjectReports(
  db: Database,
  projectId: string,
  limit = 20,
): Promise<ProjectReportRow[]> {
  return db
    .select({
      id: reports.id,
      runId: reports.runId,
      template: reports.template,
      format: reports.format,
      path: reports.path,
      evidenceComplete: reports.evidenceComplete,
      createdAt: reports.createdAt,
    })
    .from(reports)
    .innerJoin(runs, eq(reports.runId, runs.id))
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(reports.createdAt))
    .limit(limit);
}

/**
 * Последний запуск проекта, у которого есть находки. Брать «просто последний
 * прогон» нельзя: им может оказаться чат или генерация контента, и секция
 * находок опустеет при живых данных.
 */
export async function getLatestRunWithFindings(
  db: Database,
  projectId: string,
): Promise<ProjectRunRow | null> {
  const rows = await db
    .select(RUN_COLUMNS)
    .from(findings)
    .innerJoin(runs, eq(findings.runId, runs.id))
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(runs.finishedAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Последний запуск проекта, у которого есть оценки (SEO/GEO/AEO/…). */
export async function getLatestRunWithScores(
  db: Database,
  projectId: string,
): Promise<ProjectRunRow | null> {
  const rows = await db
    .select(RUN_COLUMNS)
    .from(scores)
    .innerJoin(runs, eq(scores.runId, runs.id))
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(runs.finishedAt))
    .limit(1);
  return rows[0] ?? null;
}
