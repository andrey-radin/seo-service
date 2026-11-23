import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import { findings, projects, runs } from "../schema/index";
import type { Actor } from "./access";
import { assertProjectAccess } from "./access";

/**
 * §26 (F6): read-only запросы REST API v1.
 *
 * API не читает таблицы напрямую из route-handler'ов и не отдаёт `manifest`:
 * в нём лежат входы других инструментов. Набор полей здесь — публичный
 * контракт, его изменение требует правки `docs/api-v1.md`.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ApiProjectRow {
  id: string;
  name: string;
  domain: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiRunRow {
  id: string;
  projectId: string | null;
  kind: string;
  toolId: string | null;
  status: string;
  creditsUsed: number;
  costUsd: number;
  degradations: string[];
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

function projectConditions(actor: Actor) {
  const conditions = [eq(projects.workspaceId, actor.workspaceId)];
  if (actor.role !== "admin") conditions.push(eq(projects.ownerId, actor.userId));
  return conditions;
}

export async function listApiProjects(
  db: Database,
  actor: Actor,
  limit: number,
  offset: number,
): Promise<ApiProjectRow[]> {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      domain: projects.domain,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(and(...projectConditions(actor)))
    .orderBy(desc(projects.createdAt), desc(projects.id))
    .limit(limit)
    .offset(offset);
}

export async function countApiProjects(db: Database, actor: Actor): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(and(...projectConditions(actor)));
  return rows[0]?.count ?? 0;
}

export async function getApiProject(
  db: Database,
  actor: Actor,
  projectId: string,
): Promise<ApiProjectRow | null> {
  const project = await assertProjectAccess(db, actor, projectId);
  return {
    id: project.id,
    name: project.name,
    domain: project.domain,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

export async function listApiProjectRuns(
  db: Database,
  projectId: string,
  limit: number,
  offset: number,
): Promise<ApiRunRow[]> {
  return db
    .select({
      id: runs.id,
      projectId: runs.projectId,
      kind: runs.kind,
      toolId: runs.toolId,
      status: runs.status,
      creditsUsed: runs.creditsUsed,
      costUsd: runs.costUsd,
      degradations: runs.degradations,
      startedAt: runs.startedAt,
      finishedAt: runs.finishedAt,
      createdAt: runs.createdAt,
    })
    .from(runs)
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(limit)
    .offset(offset);
}

export async function countApiProjectRuns(
  db: Database,
  projectId: string,
): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(runs)
    .where(eq(runs.projectId, projectId));
  return rows[0]?.count ?? 0;
}

/**
 * Run доступен, только если его проект доступен актору. Run без проекта
 * (служебный) через API не отдаётся: иначе можно было бы увидеть чужой прогон.
 */
export async function getApiRun(
  db: Database,
  actor: Actor,
  runId: string,
): Promise<ApiRunRow | null> {
  if (!UUID_RE.test(runId)) return null;

  const conditions = [
    eq(runs.id, runId),
    eq(projects.workspaceId, actor.workspaceId),
  ];
  if (actor.role !== "admin") conditions.push(eq(projects.ownerId, actor.userId));

  const rows = await db
    .select({
      id: runs.id,
      projectId: runs.projectId,
      kind: runs.kind,
      toolId: runs.toolId,
      status: runs.status,
      creditsUsed: runs.creditsUsed,
      costUsd: runs.costUsd,
      degradations: runs.degradations,
      startedAt: runs.startedAt,
      finishedAt: runs.finishedAt,
      createdAt: runs.createdAt,
    })
    .from(runs)
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .where(and(...conditions))
    .limit(1);

  return rows[0] ?? null;
}

export interface ApiFindingRow {
  id: string;
  ruleId: string;
  severity: string;
  url: string | null;
  evidenceRefs: string[];
  data: Record<string, unknown>;
  createdAt: Date;
}

export async function listApiRunFindings(
  db: Database,
  runId: string,
  limit: number,
  offset: number,
): Promise<ApiFindingRow[]> {
  return db
    .select({
      id: findings.id,
      ruleId: findings.ruleId,
      severity: findings.severity,
      url: findings.url,
      evidenceRefs: findings.evidenceRefs,
      data: findings.data,
      createdAt: findings.createdAt,
    })
    .from(findings)
    .where(eq(findings.runId, runId))
    .orderBy(findings.ruleId, findings.id)
    .limit(limit)
    .offset(offset);
}

export async function countApiRunFindings(
  db: Database,
  runId: string,
): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(findings)
    .where(eq(findings.runId, runId));
  return rows[0]?.count ?? 0;
}
