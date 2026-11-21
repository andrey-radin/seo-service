import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { NotFoundError, assertProjectAccess, listProjectChats } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb } from "@/lib/db";
import AppShell from "@/components/app-shell";
import ProjectChat from "@/components/project-chat";
import type { ChatRunView } from "@/lib/chat-spec";

export const dynamic = "force-dynamic";

/**
 * Чат по проекту (UI-04): вопрос → запуск `project_chat` → ответ из
 * `manifest.chat`. История читается на сервере, новые ответы добавляет клиент
 * после опроса статуса.
 */
export default async function ProjectChatPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const db = getDb();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  let project;
  try {
    project = await assertProjectAccess(db, actor, projectId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  const runs = await listProjectChats(db, projectId, 10);
  const initialChats: ChatRunView[] = runs.map((run) => ({
    runId: run.id,
    status: run.status,
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    chat: run.chat,
  }));

  return (
    <AppShell>
      <Link
        href={`/projects/${projectId}` as Route}
        className="text-sm text-zinc-500 hover:text-zinc-700"
      >
        ← {project.name}
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">Чат по проекту</h1>
      <p className="mt-1 text-sm text-zinc-600">
        {project.name} · {project.domain}
      </p>
      <ProjectChat projectId={projectId} initialChats={initialChats} />
    </AppShell>
  );
}
