import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import AutoRefresh from "@/components/auto-refresh";
import EmptyState from "@/components/empty-state";
import { StatusBadge } from "@/components/status-badge";
import Link from "next/link";
import type { Route } from "next";
import { listWorkerHeartbeats, runs } from "@seo/db";
import { desc, eq } from "drizzle-orm";
import { RUN_KIND_LABELS, runToolLabel } from "@/lib/tool-titles";
import { formatMskDateTime } from "@/lib/datetime";
import { Card } from "@/components/ui/card";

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
        })
        .from(runs)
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
        <Card className="mt-6 overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-3">Дата</th>
                <th className="px-4 py-3">Инструмент</th>
                <th className="px-4 py-3">Тип</th>
                <th className="px-4 py-3">Статус</th>
                <th className="px-4 py-3">Кредиты (израсходовано/резерв)</th>
                <th className="px-4 py-3">Деградации</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((run) => {
                const duration =
                  run.finishedAt && run.createdAt
                    ? Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000)
                    : null;
                return (
                  <tr key={run.id} className="border-b border-border last:border-0 hover:bg-muted">
                    <td className="px-4 py-3 text-muted-foreground">
                      {formatMskDateTime(run.createdAt)}
                      {duration !== null && duration >= 0 && (
                        <span className="ml-1 text-xs text-muted-foreground">· {duration}с</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium text-foreground/90">
                      <Link
                        href={`/runs/${run.id}` as Route}
                        className="hover:text-success hover:underline"
                      >
                        {runToolLabel(run.toolId) ?? "—"}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{RUN_KIND_LABELS[run.kind] ?? run.kind}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {run.creditsUsed}/{run.creditsReserved}
                    </td>
                    <td className="px-4 py-3 text-xs text-warning">
                      {run.degradations.length > 0 ? run.degradations.join(", ") : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </AppShell>
  );
}
