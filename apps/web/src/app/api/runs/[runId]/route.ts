import { NextResponse } from "next/server";
import { uuidSchema } from "@seo/shared";
import { NotFoundError, assertProjectAccess, getProjectChatRun } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * Статус и отчёт запуска чата (UI-04). Отдаём только `manifest.chat`, а не
 * манифест целиком: в нём лежат входные параметры других инструментов.
 */
async function GETImpl(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { runId } = await params;
  // Идентификатор приходит из URL: без проверки Postgres падает на касте в uuid
  // и отдаёт 500 вместо честного 404.
  if (!uuidSchema.safeParse(runId).success) {
    return NextResponse.json({ error: "Запуск не найден" }, { status: 404 });
  }
  return await withWorkspace(user.workspaceId, async () => {
  const db = getDb();
  const run = await getProjectChatRun(db, runId);
  if (run === null) return NextResponse.json({ error: "Запуск не найден" }, { status: 404 });

  if (run.projectId !== null) {
    try {
      await assertProjectAccess(
        db,
        { userId: user.id, workspaceId: user.workspaceId, role: user.role },
        run.projectId,
      );
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Запуск не найден" }, { status: 404 });
      }
      throw error;
    }
  }

  return NextResponse.json({
    runId: run.id,
    status: run.status,
    finishedAt: run.finishedAt,
    chat: run.chat ?? null,
  });
  });
}

export const GET = withUiApiError("GET /api/runs/[runId]", GETImpl);
