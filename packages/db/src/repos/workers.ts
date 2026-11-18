import { desc, eq, sql } from "drizzle-orm";
import type { Lane } from "@seo/shared";
import type { Database } from "../client";
import { workerHeartbeats } from "../schema/index";

/** Heartbeat процессов worker (§23.4): /readyz и уведомление worker_down. */

export interface WorkerHeartbeatInput {
  workerId: string;
  lane: Lane;
  version: string;
  meta?: Record<string, unknown>;
}

export async function heartbeatWorker(
  db: Database,
  input: WorkerHeartbeatInput,
): Promise<void> {
  await db
    .insert(workerHeartbeats)
    .values({
      workerId: input.workerId,
      lane: input.lane,
      version: input.version,
      meta: input.meta ?? {},
    })
    .onConflictDoUpdate({
      target: workerHeartbeats.workerId,
      set: {
        lane: input.lane,
        version: input.version,
        meta: input.meta ?? {},
        lastSeenAt: new Date(),
      },
    });
}

export interface WorkerHeartbeatRow {
  workerId: string;
  lane: Lane;
  version: string;
  startedAt: Date;
  lastSeenAt: Date;
  meta: Record<string, unknown>;
  stale: boolean;
}

export async function listWorkerHeartbeats(
  db: Database,
  staleSeconds = 90,
): Promise<WorkerHeartbeatRow[]> {
  const rows = await db
    .select()
    .from(workerHeartbeats)
    .orderBy(desc(workerHeartbeats.lastSeenAt))
    .limit(50);

  const threshold = Date.now() - staleSeconds * 1000;
  return rows.map((row) => ({
    workerId: row.workerId,
    lane: row.lane as Lane,
    version: row.version,
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
    meta: row.meta,
    stale: row.lastSeenAt.getTime() < threshold,
  }));
}

export async function removeWorkerHeartbeat(db: Database, workerId: string): Promise<void> {
  await db.delete(workerHeartbeats).where(eq(workerHeartbeats.workerId, workerId));
}

/** Диагностика /readyz: сколько миграций применено. */
export async function appliedMigrations(db: Database): Promise<string[]> {
  const result = await db.execute<{ name: string }>(sql`
    SELECT name FROM schema_migrations ORDER BY name
  `);
  return result.rows.map((row) => row.name);
}
