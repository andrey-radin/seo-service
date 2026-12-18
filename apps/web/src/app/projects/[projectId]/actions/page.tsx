import { notFound } from "next/navigation";
import { NotFoundError, listProjectActions, listProjectAssignees } from "@seo/db";
import ActionsList from "@/components/actions-list";
import { actionView, type ActionRow } from "@/lib/actions";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ProjectActionsPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { rows, assignees } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const rows = await listProjectActions(db, actor, { projectId, includeClosed: true, limit: 500 });
      const assignees = await listProjectAssignees(db, actor);
      return { rows, assignees };
    });
    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">План SEO-работ</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Это список исправлений для проекта. Аудит автоматически сворачивает сотни находок в несколько задач по корневой причине. Здесь назначают исполнителя и срок, отмечают выполненное и возвращаются к списку затронутых страниц.
        </p>
        <div className="mt-5">
          <ActionsList projectId={projectId} initialActions={rows.map((row) => actionView(row as ActionRow))} assignees={assignees} />
        </div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
