import Link from "next/link";
import type { Route } from "next";
import { listAccessibleProjects } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";

export const dynamic = "force-dynamic";

/** Список доступных проектов (UI-03): вход в карточку проекта. */
export default async function ProjectsPage() {
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const projects = await withWorkspace(user.workspaceId, () =>
    listAccessibleProjects(getDb(), actor),
  );

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-zinc-900">Проекты</h1>
        <Link
          href="/projects/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          Создать проект
        </Link>
      </div>
      {projects.length === 0 ? (
        <div className="mt-6 max-w-xl rounded-lg border border-zinc-200 bg-white p-6">
          <h2 className="font-medium text-zinc-800">Добавьте первый сайт</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Укажите домен и параметры проверки, чтобы начать аудит и мониторинг.
          </p>
          <div className="mt-4"><ProjectForm /></div>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {projects.map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}` as Route}
              className="rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
            >
              <div className="font-medium text-zinc-800">{project.name}</div>
              <div className="mt-1 text-sm text-zinc-600">{project.domain}</div>
              <div className="mt-2 text-xs text-zinc-400">
                {project.settings.region?.[0]
                  ? `Регион: ${project.settings.region.join(", ")}`
                  : "Регион не задан"}
              </div>
            </Link>
          ))}
        </div>
      )}
    </AppShell>
  );
}
