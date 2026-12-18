import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import AutoRefresh from "@/components/auto-refresh";
import RunsTable, { type RunRowView } from "@/components/runs-table";
import { listWorkerHeartbeats } from "@seo/db";
import { parseRunFilters, readRunHistory } from "@/lib/run-history";
import { RUN_KIND_LABELS, runToolLabel } from "@/lib/tool-titles";
import { formatMskDateTime } from "@/lib/datetime";

export const dynamic = "force-dynamic";

/** История запусков (§7): последние прогоны текущего пользователя. */
export default async function RunsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const filters = parseRunFilters(await searchParams);

  const { rows, projects, hasNext, hasActive, workersAlive } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const history = await readRunHistory(db, user.id, filters);
    const hasActive = history.rows.some((run) => ["queued", "running", "paused"].includes(run.status));
    const workersAlive = hasActive && (await listWorkerHeartbeats(db)).some((worker) => !worker.stale);
    return { ...history, hasActive, workersAlive };
  });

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
        История запусков пользователя {user.email} · даты по Москве
      </p>
      <AutoRefresh active={hasActive} />
      {hasActive && !workersAlive && (
        <p className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          Фоновые воркеры не отвечают — запуски в очереди не выполняются. Запустите worker
          (<code>pnpm worker:dev</code>).
        </p>
      )}
      <RunsTable rows={tableRows} filters={filters} projects={projects} hasNext={hasNext} />
    </AppShell>
  );
}
