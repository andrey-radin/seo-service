import Link from "next/link";
import type { Route } from "next";
import { listAccessibleProjects } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { Card } from "@/components/ui/card";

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
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Проекты</h1>
        <Link
          href="/projects/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          Создать проект
        </Link>
      </div>
      {projects.length === 0 ? (
        <Card className="mt-6 max-w-xl rounded-lg border border-border bg-card p-6">
          <h2 className="font-medium text-foreground/90">Добавьте первый сайт</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Укажите домен и параметры проверки, чтобы начать аудит и мониторинг.
          </p>
          <div className="mt-4"><ProjectForm /></div>
        </Card>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {projects.map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}` as Route}
              className="rounded-lg border border-border bg-card p-4 hover:border-success/30 hover:bg-emerald-500/10/30"
            >
              <div className="font-medium text-foreground/90">{project.name}</div>
              <div className="mt-1 text-sm text-muted-foreground">{project.domain}</div>
              <div className="mt-2 text-xs text-muted-foreground">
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
