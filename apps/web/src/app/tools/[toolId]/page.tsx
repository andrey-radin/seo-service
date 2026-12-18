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
import { formatMskDateTime } from "@/lib/datetime";
import AppShell from "@/components/app-shell";
import RunForm from "@/components/run-form";
import { StatusBadge } from "@/components/status-badge";
import { runs } from "@seo/db";
import { and, desc, eq, inArray } from "drizzle-orm";

export const dynamic = "force-dynamic";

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
      <Link href={contextProjectId ? `/projects/${contextProjectId}` as Route : "/tools"} className="text-sm text-muted-foreground hover:text-foreground/80">
        {contextProjectId ? "← Проект" : "← Инструменты"}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">{spec.titleRu}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{spec.descriptionRu}</p>
      {toolRequirement(spec.id) && (
        <p className="mt-2 inline-block rounded bg-warning/10 px-2 py-1 text-xs text-warning">
          {toolRequirement(spec.id) === "yandex"
            ? "Для запуска нужен OAuth-токен Яндекса — подключите его в настройках проекта."
            : "Для запуска нужна настроенная LLM-модель."}
        </p>
      )}

      <div className="mt-6 flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="w-full max-w-2xl rounded-lg border border-border bg-card p-4 lg:w-2/3">
          <h2 className="text-base font-medium text-muted-foreground">Запуск</h2>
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

        <div className="w-full rounded-lg border border-border bg-card p-4 lg:w-1/3">
          <h2 className="text-base font-medium text-muted-foreground">
            История прогонов <span className="text-muted-foreground">· последние 10</span>
          </h2>
          {recentRuns.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Этот инструмент ещё не запускался в ваших проектах.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {recentRuns.map((run) => {
                const duration =
                  run.finishedAt && run.createdAt
                    ? Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000)
                    : null;
                return (
                  <li key={run.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm text-foreground/90">
                        {run.projectId
                          ? (projectName.get(run.projectId) ?? run.projectId.slice(0, 8))
                          : "—"}
                      </span>
                      <StatusBadge status={run.status} />
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {formatMskDateTime(run.createdAt)}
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
