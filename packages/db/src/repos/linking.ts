import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Database } from "../client";
import {
  crawlLinks,
  crawlPages,
  keywords,
  keywordSets,
  keywordTargets,
  positions,
  runs,
  todoTasks,
} from "../schema/index";

/**
 * F-T2-07 (§17.15–17.16): чтение данных для каннибализации и перелинковки и
 * запись TO DO. Всё, что нужно инструменту, уже лежит в БД — краул, позиции и
 * назначенные target; поэтому прогон не тратит кредиты и не ходит в сеть.
 */

export interface PositionSnapshotRow {
  keywordId: string;
  phrase: string;
  /** YYYY-MM-DD. */
  date: string;
  engine: string;
  region: string;
  device: string;
  organicPosition: number | null;
  rankingUrl: string | null;
  ourUrls: string[];
  status: string;
}

export interface ListPositionSnapshotsInput {
  projectId: string;
  /** Окно в днях: срезы старше не читаются. */
  windowDays: number;
  keywordSetId?: string | null;
  now?: Date;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Срезы позиций проекта за окно (по возрастанию даты внутри запроса). */
export async function listPositionSnapshots(
  db: Database,
  input: ListPositionSnapshotsInput,
): Promise<PositionSnapshotRow[]> {
  const now = input.now ?? new Date();
  const cutoff = isoDay(new Date(now.getTime() - input.windowDays * 24 * 60 * 60 * 1000));
  const filters = [eq(keywordSets.projectId, input.projectId), gte(positions.date, cutoff)];
  if (input.keywordSetId) filters.push(eq(keywords.setId, input.keywordSetId));

  const rows = await db
    .select({
      keywordId: keywords.id,
      phrase: keywords.phrase,
      date: positions.date,
      engine: positions.engine,
      region: positions.region,
      device: positions.device,
      organicPosition: positions.organicPosition,
      rankingUrl: positions.rankingUrl,
      ourUrls: positions.ourUrls,
      status: positions.status,
    })
    .from(positions)
    .innerJoin(keywords, eq(positions.keywordId, keywords.id))
    .innerJoin(keywordSets, eq(keywords.setId, keywordSets.id))
    .where(and(...filters))
    .orderBy(asc(keywords.id), asc(positions.date));

  return rows.map((row) => ({
    keywordId: row.keywordId,
    phrase: row.phrase,
    date: row.date,
    engine: row.engine,
    region: row.region,
    device: row.device,
    organicPosition: row.organicPosition,
    rankingUrl: row.rankingUrl,
    ourUrls: Array.isArray(row.ourUrls) ? row.ourUrls : [],
    status: row.status,
  }));
}

export interface KeywordTargetRow {
  keywordId: string;
  phrase: string;
  url: string;
  isPrimary: boolean;
}

/** Назначенные целевые URL проекта (вход для признака `multi_target`). */
export async function listProjectKeywordTargets(
  db: Database,
  projectId: string,
  keywordSetId?: string | null,
): Promise<KeywordTargetRow[]> {
  const filters = [eq(keywordSets.projectId, projectId)];
  if (keywordSetId) filters.push(eq(keywords.setId, keywordSetId));

  return db
    .select({
      keywordId: keywords.id,
      phrase: keywords.phrase,
      url: keywordTargets.url,
      isPrimary: keywordTargets.isPrimary,
    })
    .from(keywordTargets)
    .innerJoin(keywords, eq(keywordTargets.keywordId, keywords.id))
    .innerJoin(keywordSets, eq(keywords.setId, keywordSets.id))
    .where(and(...filters))
    .orderBy(asc(keywords.id), asc(keywordTargets.url));
}

export interface CrawlGraphPage {
  url: string;
  title: string | null;
}

export interface CrawlGraphLink {
  src: string;
  dst: string;
  anchor: string | null;
  internal: boolean;
}

export interface CrawlGraphRow {
  runId: string;
  pages: CrawlGraphPage[];
  links: CrawlGraphLink[];
}

/**
 * Граф последнего краула проекта. Если краула не было — `null`: перелинковку
 * считать не на чем, и это честнее, чем пустой отчёт «всё хорошо».
 */
export async function getLatestCrawlGraph(
  db: Database,
  projectId: string,
): Promise<CrawlGraphRow | null> {
  const latest = await db
    .select({ runId: crawlPages.runId })
    .from(crawlPages)
    .innerJoin(runs, eq(runs.id, crawlPages.runId))
    .where(eq(runs.projectId, projectId))
    .orderBy(desc(runs.createdAt), desc(crawlPages.createdAt))
    .limit(1);
  const runId = latest[0]?.runId;
  if (!runId) return null;

  const pageRows = await db
    .select({ url: crawlPages.url, meta: crawlPages.meta })
    .from(crawlPages)
    .where(eq(crawlPages.runId, runId));
  const linkRows = await db
    .select({
      src: crawlLinks.src,
      dst: crawlLinks.dst,
      anchor: crawlLinks.anchor,
      internal: crawlLinks.internal,
    })
    .from(crawlLinks)
    .where(and(eq(crawlLinks.runId, runId), eq(crawlLinks.internal, true)));

  return {
    runId,
    pages: pageRows.map((row) => ({
      url: row.url,
      title: typeof row.meta?.title === "string" ? row.meta.title : null,
    })),
    links: linkRows.map((row) => ({
      src: row.src,
      dst: row.dst,
      anchor: row.anchor,
      internal: row.internal,
    })),
  };
}

export interface TodoTaskUpsertRecord {
  taskKey: string;
  sourceKind: string;
  sourceRef?: string | null;
  ruleId: string;
  scope: string;
  scopeRef: string;
  titleRu: string;
  impact: number;
  effort: number;
  priority: number;
  affected: readonly string[];
}

export interface UpsertTodoTasksInput {
  projectId: string;
  runId: string;
  tasks: readonly TodoTaskUpsertRecord[];
}

/**
 * Запись TO DO с lifecycle §16.3: задача не дублируется (уникальна по
 * project + task_key). `done`/`resolved_auto` при повторном обнаружении
 * переоткрываются, `ignored` и `in_progress` остаются как есть — ручное решение
 * автоматика не перетирает.
 */
export async function upsertTodoTasks(
  db: Database,
  input: UpsertTodoTasksInput,
): Promise<number> {
  if (input.tasks.length === 0) return 0;
  const now = new Date();
  const inserted = await db
    .insert(todoTasks)
    .values(
      input.tasks.map((task) => ({
        projectId: input.projectId,
        taskKey: task.taskKey,
        sourceKind: task.sourceKind,
        sourceRef: task.sourceRef ?? null,
        ruleId: task.ruleId,
        scope: task.scope,
        scopeRef: task.scopeRef,
        titleRu: task.titleRu,
        impact: task.impact,
        effort: task.effort,
        priority: task.priority,
        affected: [...task.affected],
        status: "open",
        firstSeenRun: input.runId,
        lastSeenRun: input.runId,
      })),
    )
    .onConflictDoUpdate({
      target: [todoTasks.projectId, todoTasks.taskKey],
      set: {
        sourceKind: sql`excluded.source_kind`,
        sourceRef: sql`excluded.source_ref`,
        ruleId: sql`excluded.rule_id`,
        titleRu: sql`excluded.title_ru`,
        impact: sql`excluded.impact`,
        effort: sql`excluded.effort`,
        priority: sql`excluded.priority`,
        affected: sql`excluded.affected`,
        lastSeenRun: sql`excluded.last_seen_run`,
        updatedAt: now,
        status: sql`CASE
          WHEN ${todoTasks.status} IN ('done', 'resolved_auto') THEN 'open'
          ELSE ${todoTasks.status}
        END`,
        resolvedRun: sql`CASE
          WHEN ${todoTasks.status} IN ('done', 'resolved_auto') THEN NULL
          ELSE ${todoTasks.resolvedRun}
        END`,
      },
    })
    .returning({ id: todoTasks.id });
  return inserted.length;
}

export interface TodoTaskRow {
  id: string;
  taskKey: string;
  ruleId: string | null;
  scope: string;
  scopeRef: string | null;
  titleRu: string;
  priority: number;
  affected: string[];
  status: string;
  dueDate: string | null;
}

/** Открытые задачи проекта (для UI/отчёта). */
export async function listTodoTasks(
  db: Database,
  projectId: string,
  statuses: readonly string[] = ["open", "in_progress"],
): Promise<TodoTaskRow[]> {
  const rows = await db
    .select({
      id: todoTasks.id,
      taskKey: todoTasks.taskKey,
      ruleId: todoTasks.ruleId,
      scope: todoTasks.scope,
      scopeRef: todoTasks.scopeRef,
      titleRu: todoTasks.titleRu,
      priority: todoTasks.priority,
      affected: todoTasks.affected,
      status: todoTasks.status,
      dueDate: todoTasks.dueDate,
    })
    .from(todoTasks)
    .where(and(eq(todoTasks.projectId, projectId), inArray(todoTasks.status, [...statuses])))
    .orderBy(desc(todoTasks.priority));
  return rows.map((row) => ({
    ...row,
    affected: Array.isArray(row.affected) ? row.affected : [],
  }));
}
