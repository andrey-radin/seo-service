import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../client";
import { jobs, jobsArchive, projects, runs, users } from "../schema/index";
import { getCreditsState, reserveCredits } from "./credits";
import {
  EnqueueValidationError,
  lockVisibleJobWithRun,
  recomputeRunStatusInTransaction,
  settleLockedJobCredits,
} from "./runs";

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

/** Narrow cross-workspace lookup used only to resolve the tenant before mutation. */
export async function getJobRunIdForBroker(db: Database, jobId: string): Promise<string | null> {
  const result = await db.execute<{ runId: string }>(sql`
    SELECT run_id AS "runId" FROM jobs WHERE id = ${jobId}
  `);
  return result.rows[0]?.runId ?? null;
}

/** Все задания активной очереди, большие payload/lastErrorDetail — не показываем. */
export async function listAdminJobs(
  db: Database,
  options: { workspaceId: string; status?: string; limit?: number },
): Promise<{
  jobs: Array<Omit<AdminJobRow, "payload" | "lastErrorDetail">>;
  archive: Array<{ id: string; status: string; archivedReason: string | null; archivedAt: Date }>;
}> {
  const limit = Math.min(options.limit ?? 200, 1000);
  const tenant = eq(sql`coalesce(${projects.workspaceId}, ${users.workspaceId})`, options.workspaceId);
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
    .leftJoin(runs, eq(jobs.runId, runs.id))
    .leftJoin(projects, eq(runs.projectId, projects.id))
    .leftJoin(users, eq(runs.initiatedBy, users.id))
    .orderBy(desc(jobs.updatedAt))
    .limit(limit);

  const jobRows = options.status
    ? await base.where(and(eq(jobs.status, options.status), tenant))
    : await base.where(tenant);

  const archiveRows = await db
    .select({
      id: jobsArchive.id,
      status: jobsArchive.status,
      archivedReason: jobsArchive.archivedReason,
      archivedAt: jobsArchive.archivedAt,
    })
    .from(jobsArchive)
    .leftJoin(runs, eq(jobsArchive.runId, runs.id))
    .leftJoin(projects, eq(runs.projectId, projects.id))
    .leftJoin(users, eq(runs.initiatedBy, users.id))
    .where(tenant)
    .orderBy(desc(jobsArchive.archivedAt))
    .limit(50);

  return {
    jobs: jobRows,
    archive: archiveRows,
  };
}

/**
 * Вернуть «мёртвое» задание в очередь: сброс счётчика попыток и доступности.
 * Если терминальный резерв уже был списан/возвращён, retry восстанавливает его
 * до открытия джобы. Возвращает false, если задание не в статусе `dead`.
 */
export async function retryDeadJob(db: Database, jobId: string): Promise<boolean> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const { run, job } = await lockVisibleJobWithRun(tx, jobId);
    if (run.cancelRequested) throw new EnqueueValidationError("Run cancellation requested");
    if (job.status !== "dead") return false;

    if (job.kind === "pipeline_orchestrator") {
      const children = await tx.execute<{ id: string }>(sql`
        SELECT id FROM jobs
        WHERE run_id = ${run.id} AND id <> ${job.id} AND unit_index IS NOT NULL
        LIMIT 1
      `);
      if (children.rows.length > 0) {
        throw new EnqueueValidationError("Pipeline orchestrator with materialized units cannot be retried directly");
      }
    }

    const cost = Number(job.costEstimate);
    if (job.creditsSettled && cost > 0) {
      const state = await getCreditsState(tx, run.initiatedBy, run.creditDate);
      if (!state) throw new EnqueueValidationError("Credits state not found for queue retry");
      await reserveCredits(tx, {
        userId: run.initiatedBy,
        runId: run.id,
        amount: cost,
        dailyLimit: state.dailyLimit,
        date: run.creditDate,
      });
      await tx.execute(sql`
        UPDATE runs SET credits_reserved = credits_reserved + ${cost}::numeric
        WHERE id = ${run.id}
      `);
    }

    const updated = await tx
      .update(jobs)
      .set({
        status: "queued",
        attempts: 0,
        deferrals: 0,
        completeness: null,
        lockedBy: null,
        lockedAt: null,
        heartbeatAt: null,
        cancelRequested: false,
        creditsSettled: false,
        errorClass: null,
        lastError: null,
        lastErrorDetail: null,
        availableAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, "dead")))
      .returning({ id: jobs.id });
    if (updated.length === 0) return false;

    await recomputeRunStatusInTransaction(tx, run.id);
    return true;
  });
}

type DiscardDependent = {
  id: string;
  costEstimate: number;
  creditsSettled: boolean;
};

async function lockQueuedDependents(
  tx: Database,
  runId: string,
  rootId: string,
): Promise<DiscardDependent[]> {
  const result = await tx.execute<DiscardDependent>(sql`
    WITH RECURSIVE dependents(id) AS (
      SELECT j.id::text
      FROM jobs j
      WHERE j.run_id = ${runId}
        AND j.id <> ${rootId}
        AND j.depends_on @> jsonb_build_array(${rootId}::text)
      UNION
      SELECT j.id::text
      FROM jobs j
      JOIN dependents d ON j.depends_on @> jsonb_build_array(d.id)
      WHERE j.run_id = ${runId}
        AND j.id <> ${rootId}
    )
    SELECT j.id, j.cost_estimate AS "costEstimate",
           j.credits_settled AS "creditsSettled"
    FROM jobs j
    JOIN dependents d ON d.id::uuid = j.id
    WHERE j.status IN ('queued', 'paused')
    ORDER BY j.created_at, j.id
    FOR UPDATE OF j
  `);
  return result.rows;
}

async function cancelLockedDependents(
  tx: Database,
  run: Awaited<ReturnType<typeof lockVisibleJobWithRun>>["run"],
  dependents: DiscardDependent[],
): Promise<void> {
  for (const dependent of dependents) {
    await tx.execute(sql`
      UPDATE jobs
      SET status = 'cancelled',
          error_class = 'cancelled',
          last_error = 'Запуск отменён',
          locked_by = NULL,
          locked_at = NULL,
          heartbeat_at = NULL,
          cancel_requested = true,
          updated_at = now()
      WHERE id = ${dependent.id}
    `);
    await settleLockedJobCredits(tx, run, dependent, 0, "cancelled");
  }
}

/**
 * Отменить задание (queued/paused → cancelled) с fenced zero-spend settlement.
 * Уже выполняющиеся не трогаем — ими владеет воркер, отмена для них cooperative.
 */
export async function discardJob(db: Database, jobId: string): Promise<boolean> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const { run, job } = await lockVisibleJobWithRun(tx, jobId);
    if (!["queued", "paused"].includes(job.status)) return false;

    if (job.kind === "pipeline_orchestrator") {
      const children = await tx.execute<{ id: string }>(sql`
        SELECT id FROM jobs
        WHERE run_id = ${run.id} AND id <> ${job.id} AND unit_index IS NOT NULL
        LIMIT 1
      `);
      if (children.rows.length > 0) {
        throw new EnqueueValidationError("Pipeline orchestrator with materialized units cannot be discarded directly");
      }
    }

    const updated = await tx
      .update(jobs)
      .set({
        status: "cancelled",
        errorClass: "cancelled",
        lastError: "Запуск отменён",
        lockedBy: null,
        lockedAt: null,
        heartbeatAt: null,
        cancelRequested: true,
        updatedAt: new Date(),
      })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["queued", "paused"])))
      .returning({ id: jobs.id });
    if (updated.length === 0) return false;

    // The owning run lock keeps claim/reclaim out while the transitive closure
    // is locked and cancelled. Settle only after every affected unit is locked,
    // so any settlement error rolls the root, leases and run status back together.
    const dependents = await lockQueuedDependents(tx, run.id, job.id);
    await settleLockedJobCredits(tx, run, job, 0, "cancelled");
    await cancelLockedDependents(tx, run, dependents);
    await recomputeRunStatusInTransaction(tx, run.id);
    return true;
  });
}
