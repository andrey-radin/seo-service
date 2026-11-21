import Link from "next/link";
import type { Route } from "next";
import { listAccessibleProjects } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb } from "@/lib/db";
import AppShell from "@/components/app-shell";

export const dynamic = "force-dynamic";

/** Список доступных проектов (UI-03): вход в карточку проекта. */
export default async function ProjectsPage() {
  const user = await requireUser();
  const projects = await listAccessibleProjects(getDb(), {
    userId: user.id,
    workspaceId: user.workspaceId,
    role: user.role,
  });

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Проекты</h1>
      {projects.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-500">
          Проектов пока нет. Проект создаётся вместе с первым аудитом или через Admin UI.
        </p>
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
