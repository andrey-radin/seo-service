import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { listAccessibleProjects } from "@seo/db";
import { PipelineNotFoundError } from "@seo/tools";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { pipelineFormSpec } from "@/lib/tool-form";
import { loadRunFormOptions } from "@/lib/run-form-data";
import AppShell from "@/components/app-shell";
import RunForm from "@/components/run-form";

export const dynamic = "force-dynamic";

/** Форма запуска сценария (§16): шаги собираются оркестратором в worker. */
export default async function ScenarioRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ templateId: string }>;
  searchParams: Promise<{ from?: string; project?: string }>;
}) {
  const { templateId } = await params;
  const { from, project: requestedProjectId } = await searchParams;
  const backHref = requestedProjectId ? `/projects/${requestedProjectId}` : from === "tools" ? "/tools" : "/scenarios";
  const backLabel = requestedProjectId ? "Проект" : from === "tools" ? "Инструменты" : "SEO-работы";
  const user = await requireUser();

  let spec;
  try {
    spec = pipelineFormSpec(templateId);
  } catch (error) {
    if (error instanceof PipelineNotFoundError) notFound();
    throw error;
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const { projects, runOptions } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const projects = await listAccessibleProjects(db, actor);
    return { projects, runOptions: await loadRunFormOptions(db, projects) };
  });

  const contextProjectId = requestedProjectId && projects.some((project) => project.id === requestedProjectId)
    ? requestedProjectId
    : undefined;
  const steps = Object.entries(spec.stepTitlesRu ?? {});

  return (
    <AppShell>
      <Link href={(contextProjectId ? `/projects/${contextProjectId}` : backHref) as Route} className="text-sm text-zinc-500 hover:text-zinc-700">
        ← {contextProjectId ? "Проект" : backLabel}
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">{spec.titleRu}</h1>
      <p className="mt-1 max-w-2xl text-sm text-zinc-600">{spec.descriptionRu}</p>

      {steps.length > 0 && (
        <div className="mt-4 max-w-2xl rounded-lg border border-zinc-200 bg-white p-4">
          <h2 className="text-sm font-medium text-zinc-500">Как проходит сценарий</h2>
          <ol className="mt-2 space-y-1">
            {steps.map(([stepId, title], index) => (
              <li key={stepId} className="flex items-start gap-2 text-sm text-zinc-700">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-semibold text-emerald-700">
                  {index + 1}
                </span>
                <span>{title}</span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-zinc-400">
            Шаги выполняются автоматически; результат появится в разделе «Запуски».
          </p>
        </div>
      )}

      <div className="mt-6 max-w-2xl rounded-lg border border-zinc-200 bg-white p-4">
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
    </AppShell>
  );
}
