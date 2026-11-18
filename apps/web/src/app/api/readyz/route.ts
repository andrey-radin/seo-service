import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/db";
import { appliedMigrations, listWorkerHeartbeats } from "@seo/db";

export const dynamic = "force-dynamic";

/**
 * readiness: БД доступна, миграции применены, хотя бы один worker-процесс жив.
 * Внешний мониторинг (Uptime Kuma) дёргает этот эндпоинт (§23.4).
 */

export async function GET() {
  const problems: string[] = [];

  let workers: Awaited<ReturnType<typeof listWorkerHeartbeats>> = [];
  try {
    const handle = getDatabase();
    await handle.pool.query("SELECT 1");
    workers = await listWorkerHeartbeats(handle.db, 150);
    const liveWorkers = workers.filter((worker) => !worker.stale);
    if (liveWorkers.length === 0) problems.push("no_live_worker");
  } catch {
    problems.push("db_unavailable");
  }

  let migrations: string[] = [];
  try {
    const handle = getDatabase();
    migrations = await appliedMigrations(handle.db);
  } catch {
    problems.push("migrations_unavailable");
  }

  const ok = problems.length === 0;
  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      problems,
      migrations: migrations.length,
      workers: workers.map((worker) => ({
        lane: worker.lane,
        stale: worker.stale,
        lastSeenAt: worker.lastSeenAt,
      })),
      ts: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 },
  );
}
