import { notFound } from "next/navigation";
import { NotFoundError, assertProjectAccess, listProjectChats } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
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
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  let data;
  try {
    data = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      const runs = await listProjectChats(db, projectId, 10);
      return { project, runs };
    });
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const { project, runs } = data;
  const initialChats: ChatRunView[] = runs.map((run) => ({
    runId: run.id,
    status: run.status,
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    chat: run.chat,
  }));

  return (
    <>
      <h2 className="text-lg font-semibold text-foreground">Чат по проекту</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {project.name} · {project.domain}
      </p>
      <ProjectChat projectId={projectId} initialChats={initialChats} />
    </>
  );
}
