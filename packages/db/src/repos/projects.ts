import { and, asc, desc, eq, exists, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import {
  clusterItems,
  clusters,
  crawlPages,
  findings,
  keywordSets,
  keywords,
  positions,
  reports,
  runs,
  scores,
  strategyRecommendations,
  todoTasks,
} from "../schema/index";

import { projects, type ProjectSettings } from "../schema/index";
import { assertProjectAccess, type Actor } from "./access";
import { writeAuditLog } from "./audit";

export class ProjectDomainConflictError extends Error {
  constructor() {
    super("Проект с таким доменом уже существует");
    this.name = "ProjectDomainConflictError";
  }
}

/** Accept a hostname or HTTP(S) URL and persist only its canonical host. */
export function normalizeProjectDomain(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new Error("Некорректный домен");
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Некорректный домен");
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || !host.includes(".") || host.length > 253 || /\s/.test(host)) {
    throw new Error("Укажите домен вида example.ru");
  }
  return host;
}

function assertActorScope(actor: Actor): void {
  const workspaceId = currentWorkspaceId();
  if (workspaceId !== actor.workspaceId) {
    throw new Error("Project operation workspace does not match actor workspace");
  }
}

export interface CreateProjectInput {
  name: string;
  domain: string;
  settings?: Partial<ProjectSettings>;
}

export async function createProject(
  db: Database,
  actor: Actor,
  input: CreateProjectInput,
): Promise<typeof projects.$inferSelect> {
  assertActorScope(actor);
  const name = input.name.trim();
  const domain = normalizeProjectDomain(input.domain);
  if (!name) throw new Error("Название проекта обязательно");

  try {
    return await db.transaction(async (txc) => {
      const tx = txc as unknown as Database;
      const rows = await tx
        .insert(projects)
        .values({
          workspaceId: actor.workspaceId,
          ownerId: actor.userId,
          name,
          domain,
          settings: input.settings ?? {},
        })
        .returning();
      const project = rows[0];
      if (!project) throw new Error("Project insert returned no row");
      await writeAuditLog(tx, {
        userId: actor.userId,
        action: "project.create",
        target: `project:${project.id}`,
        meta: { workspaceId: actor.workspaceId, domain },
      });
      return project;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ProjectDomainConflictError();
    throw error;
  }
}

export interface UpdateProjectInput {
  name?: string;
  domain?: string;
  settings?: Partial<ProjectSettings>;
}

export async function updateProject(
  db: Database,
  actor: Actor,
  projectId: string,
  input: UpdateProjectInput,
): Promise<typeof projects.$inferSelect | null> {
  assertActorScope(actor);
  const values: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new Error("Название проекта обязательно");
    values.name = name;
  }
  if (input.domain !== undefined) values.domain = normalizeProjectDomain(input.domain);

  try {
    return await db.transaction(async (txc) => {
      const tx = txc as unknown as Database;
      const existing = await assertProjectAccess(tx, actor, projectId);
      if (input.settings !== undefined) {
        values.settings = { ...existing.settings, ...input.settings };
      }
      const conditions = [eq(projects.id, projectId), eq(projects.workspaceId, actor.workspaceId)];
      if (actor.role !== "admin") conditions.push(eq(projects.ownerId, actor.userId));
      const rows = await tx
        .update(projects)
        .set(values)
        .where(and(...conditions))
        .returning();
      const project = rows[0];
      if (!project) return null;
      await writeAuditLog(tx, {
        userId: actor.userId,
        action: "project.update",
        target: `project:${project.id}`,
        meta: {
          workspaceId: actor.workspaceId,
          changedFields: Object.keys(values).filter((key) => key !== "updatedAt"),
        },
      });
      return project;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ProjectDomainConflictError();
    throw error;
  }
}

/**
 * F-T1-20: каскадное удаление проекта. Потверждение домена обязательно:
 * инструмент не удаляет проект по одному UUID без явного совпадения домена.
 */
export async function deleteProjectChecked(
  db: Database,
  input: { projectId: string; confirmDomain: string },
): Promise<{ deleted: boolean; reason?: string }> {
  const [project] = await db
    .select({ id: projects.id, domain: projects.domain })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .limit(1);
  if (!project) return { deleted: false, reason: "project_not_found" };
  if (project.domain.trim().toLowerCase() !== input.confirmDomain.trim().toLowerCase()) {
    return { deleted: false, reason: "domain_mismatch" };
  }
  await db.delete(projects).where(eq(projects.id, input.projectId));
  return { deleted: true };
}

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

export interface ProjectScorePointRow {
  finishedAt: Date | null;
  kind: string;
  scope: string;
  url: string | null;
  value: number;
}

/**
 * История оценок сайта по прогонам (scope='site'), свежие сверху.
 * Для графика динамики SEO/GEO-скора на странице проекта.
 */
export async function listProjectScoreHistory(
  db: Database,
  projectId: string,
  limit = 120,
): Promise<ProjectScorePointRow[]> {
  return db
    .select({
      finishedAt: runs.finishedAt,
      kind: scores.kind,
      scope: scores.scope,
      url: scores.url,
      value: scores.value,
    })
    .from(scores)
    .innerJoin(runs, eq(scores.runId, runs.id))
    .where(and(eq(runs.projectId, projectId), eq(scores.scope, "site")))
    .orderBy(desc(runs.finishedAt))
    .limit(limit);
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

export interface LatestManifestRow {
  runId: string;
  toolId: string | null;
  createdAt: Date;
  manifest: Record<string, unknown>;
}

/**
 * Последний запуск проекта, в манифесте которого есть ключ (например,
 * `aiReferrals` или `brandPerception`). Так карточка показывает свежий
 * результат инструмента, не зная заранее его runId.
 */
export async function getLatestRunManifestWithKey(
  db: Database,
  projectId: string,
  manifestKey: string,
): Promise<LatestManifestRow | null> {
  const rows = await db
    .select({
      runId: runs.id,
      toolId: runs.toolId,
      createdAt: runs.createdAt,
      manifest: runs.manifest,
    })
    .from(runs)
    .where(and(eq(runs.projectId, projectId), sql`${runs.manifest} ? ${manifestKey}`))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    runId: row.runId,
    toolId: row.toolId,
    createdAt: row.createdAt,
    manifest: (row.manifest ?? {}) as Record<string, unknown>,
  };
}

/** Оценка сайта есть и при нуле находок. Несколько оценок не дублируют запуск. */
function completedAudits(db: Database, projectId: string) {
  return db
    .select(RUN_COLUMNS)
    .from(runs)
    .where(and(
      eq(runs.projectId, projectId),
      eq(runs.status, "done"),
      isNotNull(runs.finishedAt),
      exists(db.select({ runId: scores.runId }).from(scores).where(and(
        eq(scores.runId, runs.id), eq(scores.kind, "seo"), eq(scores.scope, "site"),
      ))),
    ))
    .orderBy(desc(runs.finishedAt), desc(runs.id));
}

export async function getLatestRunWithFindings(
  db: Database,
  projectId: string,
): Promise<ProjectRunRow | null> {
  const rows = await completedAudits(db, projectId).limit(1);
  return rows[0] ?? null;
}

export async function getProjectPageAudit(db: Database, actor: Actor, projectId: string, url: string) {
  assertActorScope(actor);
  await assertProjectAccess(db, actor, projectId);
  // Сначала выбираем аудиты, иначе пропущенный адрес подменится более старым обходом.
  const history = await completedAudits(db, projectId).limit(2);
  const runIds = history.map((run) => run.id);
  const pages = await db.select({
    runId: crawlPages.runId, status: crawlPages.status, finalUrl: crawlPages.finalUrl, meta: crawlPages.meta,
  }).from(crawlPages).where(and(inArray(crawlPages.runId, runIds), eq(crawlPages.url, url)))
    .orderBy(desc(crawlPages.createdAt), desc(crawlPages.id));
  const issues = await db.selectDistinct({
    runId: findings.runId, ruleId: findings.ruleId, severity: findings.severity,
  }).from(findings).where(and(inArray(findings.runId, runIds), eq(findings.url, url)))
    .orderBy(asc(findings.ruleId));
  const tasks = await db.select({
    id: todoTasks.id, title: todoTasks.titleRu, status: todoTasks.status, ruleId: todoTasks.ruleId,
  }).from(todoTasks).where(and(eq(todoTasks.projectId, projectId), sql`jsonb_exists(${todoTasks.affected}, ${url})`))
    .orderBy(desc(todoTasks.priority), asc(todoTasks.id));
  if (!pages.length && !issues.length && !tasks.length) {
    // В мониторинге адрес может появиться раньше первого обхода.
    const [recommendation] = await db.select({ id: strategyRecommendations.id }).from(strategyRecommendations)
      .where(and(eq(strategyRecommendations.workspaceId, actor.workspaceId), eq(strategyRecommendations.projectId, projectId),
        sql`${strategyRecommendations.data}->>'url' = ${url}`)).limit(1);
    if (!recommendation) {
      const [position] = await db.select({ id: positions.keywordId }).from(positions)
        .innerJoin(keywords, eq(keywords.id, positions.keywordId))
        .innerJoin(keywordSets, eq(keywordSets.id, keywords.setId))
        .where(and(eq(keywordSets.projectId, projectId), sql`jsonb_exists(${positions.ourUrls}, ${url})`)).limit(1);
      if (!position) return null;
    }
  }
  const audits = history.map(({ id, finishedAt }) => ({
    id, finishedAt: finishedAt!,
    page: pages.find((page) => page.runId === id) ?? null,
    findings: issues.filter((issue) => issue.runId === id),
  }));
  return { audits, tasks };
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

/**
 * Отчёт чата по проекту (F-T3-04, UI-04). Живёт в `runs.manifest.chat`:
 * обработчик пишет его один раз в конце, поэтому отдельная таблица не нужна.
 */
export interface ChatReportRow {
  status: string;
  projectId: string;
  question: string;
  model: string | null;
  answer: string | null;
  citations: Array<{ ref: string; kind: string; title: string; note: string }>;
  droppedCitations: number;
  insufficientData: boolean;
  followUps: string[];
  reason: string | null;
  generatedAt: string;
}

export interface ProjectChatRunRow {
  id: string;
  status: string;
  createdAt: Date;
  finishedAt: Date | null;
  chat: ChatReportRow | null;
}

/** Тип-алиас (не interface): `db.execute<T>` требует Record<string, unknown>. */
type ChatRunDbRow = {
  id: string;
  status: string;
  /** `execute` отдаёт сырые значения: timestamptz приходит строкой. */
  created_at: Date | string;
  finished_at: Date | string | null;
  chat: ChatReportRow | null;
};

/**
 * История чата проекта: только запуски, у которых отчёт уже записан.
 * `queued`/`running` в историю не попадают — их показывает опрос в UI.
 */
export async function listProjectChats(
  db: Database,
  projectId: string,
  limit = 10,
): Promise<ProjectChatRunRow[]> {
  const result = await db.execute<ChatRunDbRow>(sql`
    SELECT id, status, created_at, finished_at, manifest->'chat' AS chat
    FROM runs
    WHERE project_id = ${projectId}
      AND tool_id = 'project_chat'
      AND manifest ? 'chat'
    ORDER BY created_at DESC
    LIMIT ${limit}
  `);
  return result.rows.map(toChatRunRow);
}

/** Один запуск чата — для опроса статуса после постановки из UI. */
export async function getProjectChatRun(
  db: Database,
  runId: string,
): Promise<(ProjectChatRunRow & { projectId: string | null }) | null> {
  const result = await db.execute<ChatRunDbRow & { project_id: string | null }>(sql`
    SELECT id, project_id, status, created_at, finished_at, manifest->'chat' AS chat
    FROM runs
    WHERE id = ${runId}
  `);
  const row = result.rows[0];
  if (!row) return null;
  return { ...toChatRunRow(row), projectId: row.project_id };
}

function toChatRunRow(row: ChatRunDbRow): ProjectChatRunRow {
  return {
    id: row.id,
    status: row.status,
    createdAt: new Date(row.created_at),
    finishedAt: row.finished_at === null ? null : new Date(row.finished_at),
    chat: row.chat,
  };
}
