import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import AutoRefresh from "@/components/auto-refresh";
import EmptyState from "@/components/empty-state";
import RunsTable, { type RunRowView } from "@/components/runs-table";
import { listWorkerHeartbeats, projects, runs } from "@seo/db";
import { desc, eq } from "drizzle-orm";
import { RUN_KIND_LABELS, runToolLabel } from "@/lib/tool-titles";
import { formatMskDateTime } from "@/lib/datetime";

export const dynamic = "force-dynamic";

/** История запусков (§7): последние прогоны текущего пользователя. */
export default async function RunsPage() {
  const user = await requireUser();

  const [rows, workerRows] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const [runRows, heartbeats] = await Promise.all([
      db
        .select({
          id: runs.id,
          toolId: runs.toolId,
          kind: runs.kind,
          status: runs.status,
          createdAt: runs.createdAt,
          finishedAt: runs.finishedAt,
          creditsReserved: runs.creditsReserved,
          creditsUsed: runs.creditsUsed,
          degradations: runs.degradations,
          projectName: projects.name,
        })
        .from(runs)
        .leftJoin(projects, eq(runs.projectId, projects.id))
        .where(eq(runs.initiatedBy, user.id))
        .orderBy(desc(runs.createdAt))
        .limit(50),
      listWorkerHeartbeats(db),
    ]);
    return [runRows, heartbeats] as const;
  });

  const hasActive = rows.some((run) =>
    ["queued", "running", "paused"].includes(run.status),
  );
  const workersAlive = workerRows.some((worker) => !worker.stale);

  const tableRows: RunRowView[] = rows.map((run) => ({
    id: run.id,
    toolLabel: runToolLabel(run.toolId) ?? "—",
    kindLabel: RUN_KIND_LABELS[run.kind] ?? run.kind,
    status: run.status,
    createdAtLabel: formatMskDateTime(run.createdAt),
    durationSec:
      run.finishedAt && run.createdAt
        ? Math.max(0, Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000))
        : null,
    creditsUsed: run.creditsUsed,
    creditsReserved: run.creditsReserved,
    degradations: run.degradations,
    projectName: run.projectName,
  }));

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Запуски</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Последние 50 прогонов пользователя {user.email}
      </p>
      <AutoRefresh active={hasActive} />
      {hasActive && !workersAlive && (
        <p className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          Фоновые воркеры не отвечают — запуски в очереди не выполняются. Запустите worker
          (<code>pnpm worker:dev</code>).
        </p>
      )}
      {rows.length === 0 ? (
        <EmptyState>
          Запусков пока нет. Запустите инструмент из раздела «Инструменты» или на карточке проекта.
        </EmptyState>
      ) : (
        <RunsTable rows={tableRows} />
      )}
    </AppShell>
  );
}
