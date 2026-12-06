import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import EmptyState from "@/components/empty-state";
import Link from "next/link";
import type { Route } from "next";
import { runs } from "@seo/db";
import { desc, eq } from "drizzle-orm";
import { RUN_KIND_LABELS, runToolLabel } from "@/lib/tool-titles";

export const dynamic = "force-dynamic";

const STATUS_STYLES: Record<string, string> = {
  completed: "bg-emerald-100 text-emerald-700",
  ok: "bg-emerald-100 text-emerald-700",
  success: "bg-emerald-100 text-emerald-700",
  running: "bg-blue-100 text-blue-700",
  paused: "bg-zinc-100 text-zinc-600",
  queued: "bg-zinc-100 text-zinc-600",
  done: "bg-emerald-100 text-emerald-700",
  pending: "bg-zinc-100 text-zinc-600",
  partial: "bg-amber-100 text-amber-800",
  failed: "bg-red-100 text-red-700",
  error: "bg-red-100 text-red-700",
  cancelled: "bg-zinc-100 text-zinc-500",
};

const STATUS_LABELS: Record<string, string> = {
  completed: "завершён",
  ok: "завершён",
  success: "завершён",
  running: "выполняется",
  paused: "приостановлен",
  queued: "в очереди",
  done: "завершён",
  pending: "ожидает",
  partial: "частично",
  failed: "ошибка",
  error: "ошибка",
  cancelled: "отменён",
};

/** История запусков (§7): последние прогоны текущего пользователя. */
export default async function RunsPage() {
  const user = await requireUser();

  const rows = await withWorkspace(user.workspaceId, () =>
    getDb()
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
  );

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Запуски</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Последние 50 прогонов пользователя {user.email}
      </p>
      {rows.length === 0 ? (
        <EmptyState>
          Запусков пока нет. Запустите инструмент из раздела «Инструменты» или на карточке проекта.
        </EmptyState>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500">
                <th className="px-4 py-3">Дата</th>
                <th className="px-4 py-3">Инструмент</th>
                <th className="px-4 py-3">Тип</th>
                <th className="px-4 py-3">Статус</th>
                <th className="px-4 py-3">Кредиты</th>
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
                  <tr key={run.id} className="border-b border-zinc-100 last:border-0 hover:bg-zinc-50">
                    <td className="px-4 py-3 text-zinc-600">
                      {run.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                      {duration !== null && duration >= 0 && (
                        <span className="ml-1 text-xs text-zinc-400">· {duration}с</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium text-zinc-800">
                      <Link
                        href={`/runs/${run.id}` as Route}
                        className="hover:text-emerald-700 hover:underline"
                      >
                        {runToolLabel(run.toolId) ?? "—"}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-zinc-600">{RUN_KIND_LABELS[run.kind] ?? run.kind}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-2 py-0.5 text-xs ${
                          STATUS_STYLES[run.status] ?? "bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {STATUS_LABELS[run.status] ?? run.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-600">
                      {run.creditsUsed}/{run.creditsReserved}
                    </td>
                    <td className="px-4 py-3 text-xs text-amber-700">
                      {run.degradations.length > 0 ? run.degradations.join(", ") : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </AppShell>
  );
}
