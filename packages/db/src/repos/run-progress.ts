import { sql } from "drizzle-orm";
import type { Database } from "../client";

/**
 * Снимок прогресса запусков пользователя для SSE-стрима (§live-events-sse).
 * Один запрос: активные прогоны (queued/running/paused) + завершившиеся
 * за последние 2 минуты — чтобы клиент узнал о финале при позднем подключении.
 * Tenant-изоляция — через RLS (app.workspace_id); initiated_by сужает до
 * «моих» прогонов, как на страницах /runs.
 */

export interface RunProgressRow {
  runId: string;
  projectId: string | null;
  status: string;
  doneJobs: number;
  totalJobs: number;
  runningKinds: string[];
  runningCompleteness: number | null;
}

type RawRunProgressRow = {
  runId: string;
  projectId: string | null;
  status: string;
  doneJobs: string | number;
  totalJobs: string | number;
  runningKinds: string[] | null;
  runningCompleteness: string | number | null;
};

export async function listActiveRunProgress(
  db: Database,
  userId: string,
): Promise<RunProgressRow[]> {
  const result = await db.execute<RawRunProgressRow>(sql`
    SELECT
      r.id AS "runId",
      r.project_id AS "projectId",
      r.status,
      count(j.id) FILTER (WHERE j.status IN ('done', 'failed', 'dead', 'cancelled')) AS "doneJobs",
      count(j.id) AS "totalJobs",
      COALESCE(array_agg(DISTINCT j.kind) FILTER (WHERE j.status = 'running'), '{}') AS "runningKinds",
      max(j.completeness) FILTER (WHERE j.status = 'running') AS "runningCompleteness"
    FROM runs r
    LEFT JOIN jobs j ON j.run_id = r.id
    WHERE r.initiated_by = ${userId}
      AND (
        r.status IN ('queued', 'running', 'paused')
        OR r.finished_at > now() - interval '2 minutes'
      )
    GROUP BY r.id
    ORDER BY r.created_at DESC
    LIMIT 50
  `);
  return result.rows.map((row) => ({
    runId: row.runId,
    projectId: row.projectId,
    status: row.status,
    doneJobs: Number(row.doneJobs),
    totalJobs: Number(row.totalJobs),
    runningKinds: row.runningKinds ?? [],
    runningCompleteness:
      row.runningCompleteness === null ? null : Number(row.runningCompleteness),
  }));
}
