import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../client";
import { jobs, jobsArchive } from "../schema/index";

/**
 * §25 «Queue/DLQ»: просмотр и разбор очереди заданий.
 *
 * DLQ — это задания со статусом `dead` (порог повторов исчерпан). Админ
 * может вернуть «мёртвое» задание в очередь (`retry`) или отменить/убрать
 * задание (`discard`). Каждая операция журналируется вызывающим (API-роут).
 */

export interface AdminJobRow {
  id: string;
  runId: string;
  kind: string;
  status: string;
  lane: string;
  method: string | null;
  attempts: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
  lastError: string | null;
  lastErrorDetail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Все задания активной очереди, большие payload/lastErrorDetail — не показываем. */
export async function listAdminJobs(
  db: Database,
  options: { status?: string; limit?: number } = {},
): Promise<{
  jobs: Array<Omit<AdminJobRow, "payload" | "lastErrorDetail">>;
  archive: Array<{ id: string; status: string; archivedReason: string | null; archivedAt: Date }>;
}> {
  const limit = Math.min(options.limit ?? 200, 1000);
  const base = db
    .select({
      id: jobs.id,
      runId: jobs.runId,
      kind: jobs.kind,
      status: jobs.status,
      lane: jobs.lane,
      method: jobs.method,
      attempts: jobs.attempts,
      maxAttempts: jobs.maxAttempts,
      lastError: jobs.lastError,
      createdAt: jobs.createdAt,
      updatedAt: jobs.updatedAt,
    })
    .from(jobs)
    .orderBy(desc(jobs.updatedAt))
    .limit(limit);

  const jobRows = options.status
    ? await base.where(eq(jobs.status, options.status))
    : await base;

  const archiveRows = await db
    .select({
      id: jobsArchive.id,
      status: jobsArchive.status,
      archivedReason: jobsArchive.archivedReason,
      archivedAt: jobsArchive.archivedAt,
    })
    .from(jobsArchive)
    .orderBy(desc(jobsArchive.archivedAt))
    .limit(50);

  return {
    jobs: jobRows,
    archive: archiveRows,
  };
}

/**
 * Вернуть «мёртвое» задание в очередь: сброс счётчика попыток и доступности.
 * Возвращает false, если задание не в статусе `dead` (конфликт).
 */
export async function retryDeadJob(db: Database, jobId: string): Promise<boolean> {
  const result = await db
    .update(jobs)
    .set({
      status: "queued",
      attempts: 0,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: false,
      errorClass: null,
      lastError: null,
      lastErrorDetail: null,
      availableAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, "dead")))
    .returning({ id: jobs.id });
  return result.length > 0;
}

/**
 * Отменить задание (queued/paused → cancelled). Уже выполняющиеся не трогаем —
 * ими владеет воркер, отмена для них — cooperative через cancelRequested.
 */
export async function discardJob(db: Database, jobId: string): Promise<boolean> {
  const result = await db
    .update(jobs)
    .set({ status: "cancelled", cancelRequested: true, updatedAt: new Date() })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["queued", "paused"])))
    .returning({ id: jobs.id });
  return result.length > 0;
}
