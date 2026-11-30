import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { NotFoundError, assertProjectAccess } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import ProjectNav from "@/components/project-nav";
import AppShell from "@/components/app-shell";

export const dynamic = "force-dynamic";

export default async function ProjectLayout({
  params,
  children,
}: {
  params: Promise<{ projectId: string }>;
  children: React.ReactNode;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  let project;
  try {
    project = await withWorkspace(user.workspaceId, () =>
      assertProjectAccess(getDb(), actor, projectId),
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  return (
    <AppShell>
      <div>
        <Link href="/projects" className="text-sm text-zinc-500 hover:text-zinc-700">
          ← Проекты
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-zinc-900">{project.name}</h1>
            <p className="mt-1 text-sm text-zinc-600">{project.domain}</p>
            <p className="mt-1 text-xs text-zinc-400">
              Регион: {project.settings.region?.join(", ") ?? "не задан"} · Устройство:{" "}
              {project.settings.deviceDefault ?? "desktop"} · Метод SERP:{" "}
              {project.settings.serpMethodDefault?.yandex ?? "auto"}
            </p>
          </div>
          <Link
            href={`/projects/${projectId}/settings` as Route}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50"
          >
            Настройки проекта
          </Link>
        </div>
        <ProjectNav projectId={projectId} />
        <div className="mt-2">{children}</div>
      </div>
    </AppShell>
  );
}
