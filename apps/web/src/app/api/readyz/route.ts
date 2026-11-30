import { NextResponse } from "next/server";
import { getDatabase, getDb, withSystem } from "@/lib/db";
import { listWorkerHeartbeats } from "@seo/db";

export const dynamic = "force-dynamic";

/**
 * readiness: БД доступна и хотя бы один worker-процесс жив.
 * Применённость/checksum миграций проверяет deployment runner/admin verifier:
 * после 0115 runtime намеренно не имеет доступа к schema_migrations.
 * Внешний мониторинг (Uptime Kuma) дёргает этот эндпоинт (§23.4).
 */

export async function GET() {
  const problems: string[] = [];

  let workers: Awaited<ReturnType<typeof listWorkerHeartbeats>> = [];
  try {
    const handle = getDatabase();
    await handle.pool.query("SELECT 1");
    workers = await withSystem(() => listWorkerHeartbeats(getDb(), 150));
    const liveWorkers = workers.filter((worker) => !worker.stale);
    if (liveWorkers.length === 0) problems.push("no_live_worker");
  } catch {
    problems.push("db_unavailable");
  }

  // schema_migrations is deployment-only after 0115. The migration runner and
  // admin verifier own journal/checksum checks; runtime readiness must not need
  // privileged credentials or degrade merely because that SELECT was revoked.
  const ok = problems.length === 0;
  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      problems,
      migrations: null,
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
