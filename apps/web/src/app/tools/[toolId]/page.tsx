import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { listAccessibleProjects } from "@seo/db";
import { ToolNotFoundError } from "@seo/tools";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { toolFormSpec } from "@/lib/tool-form";
import { toolRequirement } from "@/lib/tool-catalog";
import { loadRunFormOptions } from "@/lib/run-form-data";
import AppShell from "@/components/app-shell";
import RunForm from "@/components/run-form";
import { runs } from "@seo/db";
import { and, desc, eq, inArray } from "drizzle-orm";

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

/** Форма запуска инструмента (§15): поля строятся из Zod-схемы + история прогонов. */
export default async function ToolRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ toolId: string }>;
  searchParams: Promise<{ project?: string }>;
}) {
  const { toolId } = await params;
  const { project: requestedProjectId } = await searchParams;
  const user = await requireUser();

  let spec;
  try {
    spec = toolFormSpec(toolId);
  } catch (error) {
    if (error instanceof ToolNotFoundError) notFound();
    throw error;
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const { projects, runOptions, recentRuns } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const projects = await listAccessibleProjects(db, actor);
    const runOptions = await loadRunFormOptions(db, projects);
    const projectIds = projects.map((project) => project.id);
    const recentRuns = projectIds.length > 0
      ? await db
          .select({
            id: runs.id,
            projectId: runs.projectId,
            status: runs.status,
            createdAt: runs.createdAt,
            finishedAt: runs.finishedAt,
            creditsUsed: runs.creditsUsed,
            degradations: runs.degradations,
          })
          .from(runs)
          .where(
            and(
              eq(runs.toolId, toolId),
              eq(runs.initiatedBy, user.id),
              inArray(runs.projectId, projectIds),
            ),
          )
          .orderBy(desc(runs.createdAt))
          .limit(10)
      : [];
    return { projects, runOptions, recentRuns };
  });


  const contextProjectId = requestedProjectId && projects.some((project) => project.id === requestedProjectId)
    ? requestedProjectId
    : undefined;
  const projectName = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <AppShell>
      <Link href={contextProjectId ? `/projects/${contextProjectId}` as Route : "/tools"} className="text-sm text-zinc-500 hover:text-zinc-700">
        {contextProjectId ? "← Проект" : "← Инструменты"}
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">{spec.titleRu}</h1>
      <p className="mt-1 text-sm text-zinc-600">{spec.descriptionRu}</p>
      {toolRequirement(spec.id) && (
        <p className="mt-2 inline-block rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">
          {toolRequirement(spec.id) === "yandex"
            ? "Для запуска нужен OAuth-токен Яндекса — подключите его в настройках проекта."
            : "Для запуска нужна настроенная LLM-модель."}
        </p>
      )}

      <div className="mt-6 flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="w-full max-w-2xl rounded-lg border border-zinc-200 bg-white p-4 lg:w-2/3">
          <h2 className="text-base font-medium text-zinc-500">Запуск</h2>
          <div className="mt-3">
            <RunForm
              spec={spec}
              projects={projects.map((project) => ({
                id: project.id,
                name: project.name,
                domain: project.domain,
                regions: project.settings.region ?? [],
              }))}
              regions={runOptions.regions}
              keywordSetsByProject={runOptions.keywordSetsByProject}
              promptSetsByProject={runOptions.promptSetsByProject}
              initialProjectId={contextProjectId}
              redirectTo={contextProjectId ? `/projects/${contextProjectId}/results` : undefined}
            />
          </div>
        </div>

        <div className="w-full rounded-lg border border-zinc-200 bg-white p-4 lg:w-1/3">
          <h2 className="text-base font-medium text-zinc-500">
            История прогонов <span className="text-zinc-400">· последние 10</span>
          </h2>
          {recentRuns.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">
              Этот инструмент ещё не запускался в ваших проектах.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-zinc-100">
              {recentRuns.map((run) => {
                const duration =
                  run.finishedAt && run.createdAt
                    ? Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000)
                    : null;
                return (
                  <li key={run.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm text-zinc-800">
                        {run.projectId
                          ? (projectName.get(run.projectId) ?? run.projectId.slice(0, 8))
                          : "—"}
                      </span>
                      <span
                        className={`shrink-0 rounded px-2 py-0.5 text-xs ${
                          STATUS_STYLES[run.status] ?? "bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {run.status}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-zinc-400">
                      {run.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                      {duration !== null && duration >= 0 ? ` · ${duration}с` : ""} · кредиты{" "}
                      {run.creditsUsed}
                      {run.degradations.length > 0 ? ` · ⚠ ${run.degradations.length}` : ""}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </AppShell>
  );
}
