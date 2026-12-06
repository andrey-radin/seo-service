import Link from "next/link";
import type { Route } from "next";
import {
  listAccessibleProjects,
  listContentItems,
  listProjectActions,
  listProjectRuns,
} from "@seo/db";
import AppShell from "@/components/app-shell";
import { getDb, withWorkspace } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { contentVersionInfoByItem } from "@/lib/content-titles";
import { runToolLabel } from "@/lib/tool-titles";

export const dynamic = "force-dynamic";

const REVIEW_STATUSES = new Set(["review", "blocked", "failed"]);
const FAILED_RUN_STATUSES = new Set(["failed", "error"]);
const MAX_PROJECTS = 20;

interface InboxData {
  reviewItems: Array<{ projectId: string; projectName: string; itemId: string; title: string; status: string; updatedAt: string }>;
  failedRuns: Array<{ projectId: string; projectName: string; runId: string; toolId: string | null; kind: string; createdAt: Date }>;
  openActions: Array<{ projectId: string; projectName: string; id: string; titleRu: string; priority: number; status: string; dueDate: string | null }>;
  projectsScanned: number;
}

/** «Входящие»: всё, что ждёт решения человека, по всем доступным проектам. */
export default async function InboxPage() {
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  const data = await withWorkspace(user.workspaceId, async (): Promise<InboxData> => {
    const db = getDb();
    const projects = (await listAccessibleProjects(db, actor)).slice(0, MAX_PROJECTS);
    const reviewItems: InboxData["reviewItems"] = [];
    const failedRuns: InboxData["failedRuns"] = [];
    const openActions: InboxData["openActions"] = [];

    for (const project of projects) {
      // Один scope — одно соединение: запросы строго последовательно.
      const items = await listContentItems(db, actor, project.id, 100);
      const pending = items.filter((item) => REVIEW_STATUSES.has(item.status));
      if (pending.length > 0) {
        const versionInfo = await contentVersionInfoByItem(db, pending);
        for (const item of pending) {
          const info = versionInfo.get(item.id);
          reviewItems.push({
            projectId: project.id,
            projectName: project.name,
            itemId: item.id,
            title: info?.title ?? item.slug,
            status: item.status,
            updatedAt: item.updatedAt.toISOString(),
          });
        }
      }
      const runs = await listProjectRuns(db, project.id, 15);
      for (const run of runs) {
        if (FAILED_RUN_STATUSES.has(run.status)) {
          failedRuns.push({
            projectId: project.id,
            projectName: project.name,
            runId: run.id,
            toolId: run.toolId,
            kind: run.kind,
            createdAt: run.createdAt,
          });
        }
      }
      const actions = await listProjectActions(db, actor, { projectId: project.id, limit: 50 });
      for (const action of actions) {
        openActions.push({
          projectId: project.id,
          projectName: project.name,
          id: action.id,
          titleRu: action.titleRu,
          priority: action.priority,
          status: action.status,
          dueDate: action.dueDate,
        });
      }
    }

    openActions.sort((a, b) => b.priority - a.priority);
    reviewItems.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    failedRuns.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { reviewItems, failedRuns: failedRuns.slice(0, 20), openActions: openActions.slice(0, 15), projectsScanned: projects.length };
  });

  const empty = data.reviewItems.length === 0 && data.failedRuns.length === 0 && data.openActions.length === 0;

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Входящие</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Что требует внимания по {data.projectsScanned} проектам: ревью контента, упавшие прогоны и открытые задачи.
      </p>

      {empty ? (
        <p className="mt-6 rounded-lg border border-zinc-200 bg-white p-6 text-sm text-zinc-500">
          Ничего не ждёт решения. Запустите аудит или производство статьи — результаты появятся здесь.
        </p>
      ) : (
        <div className="mt-6 space-y-6">
          {data.reviewItems.length > 0 && (
            <section className="rounded-lg border border-zinc-200 bg-white">
              <h2 className="border-b border-zinc-100 px-4 py-3 text-sm font-medium text-zinc-700">
                Контент ждёт решения ({data.reviewItems.length})
              </h2>
              <ul className="divide-y divide-zinc-100">
                {data.reviewItems.map((item) => (
                  <li key={item.itemId} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Link
                        href={`/projects/${item.projectId}/content/${item.itemId}` as Route}
                        className="font-medium text-zinc-900 hover:text-emerald-700"
                      >
                        {item.title}
                      </Link>
                      <span className="ml-2 text-xs text-zinc-400">{item.projectName}</span>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                      item.status === "review" ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-700"
                    }`}>
                      {item.status === "review" ? "ревью" : item.status === "blocked" ? "блок" : "ошибка"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data.failedRuns.length > 0 && (
            <section className="rounded-lg border border-zinc-200 bg-white">
              <h2 className="border-b border-zinc-100 px-4 py-3 text-sm font-medium text-zinc-700">
                Упавшие прогоны ({data.failedRuns.length})
              </h2>
              <ul className="divide-y divide-zinc-100">
                {data.failedRuns.map((run) => (
                  <li key={run.runId} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Link href={`/runs/${run.runId}` as Route} className="font-medium text-zinc-900 hover:text-emerald-700">
                        {runToolLabel(run.toolId) ?? run.kind}
                      </Link>
                      <span className="ml-2 text-xs text-zinc-400">{run.projectName}</span>
                    </div>
                    <span className="shrink-0 text-xs text-zinc-400">
                      {run.createdAt.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data.openActions.length > 0 && (
            <section className="rounded-lg border border-zinc-200 bg-white">
              <h2 className="border-b border-zinc-100 px-4 py-3 text-sm font-medium text-zinc-700">
                Открытые задачи ({data.openActions.length}{data.openActions.length === 15 ? "+" : ""})
              </h2>
              <ul className="divide-y divide-zinc-100">
                {data.openActions.map((action) => (
                  <li key={action.id} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Link
                        href={`/projects/${action.projectId}/actions` as Route}
                        className="font-medium text-zinc-900 hover:text-emerald-700"
                      >
                        {action.titleRu}
                      </Link>
                      <span className="ml-2 text-xs text-zinc-400">{action.projectName}</span>
                    </div>
                    <span className="shrink-0 text-xs text-zinc-400">
                      {action.status === "in_progress" ? "в работе" : "открыта"}
                      {action.dueDate ? ` · до ${action.dueDate}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </AppShell>
  );
}
