import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { listNotifications, markNotificationRead } from "@seo/db";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/** Центр уведомлений (GET) + прочтение (POST) — только для авторизованных. */
async function GETImpl() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const rows = await withWorkspace(user.workspaceId, () =>
    listNotifications(getDb(), { userId: user.id, limit: 50 }),
  );

  return NextResponse.json({
    items: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      severity: row.severity,
      titleRu: row.titleRu,
      bodyRu: row.bodyRu,
      actionRequired: row.actionRequired,
      readAt: row.readAt,
      createdAt: row.createdAt,
      projectId: row.projectId,
      entityType: row.entityType,
      entityId: row.entityId,
    })),
    unread: rows.filter((row) => !row.readAt).length,
  });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { id?: string } | null;
  if (!body?.id || typeof body.id !== "string") {
    return NextResponse.json({ error: "id required" }, { status: 400 });
  }

  const notificationId = body.id;
  await withWorkspace(user.workspaceId, () =>
    markNotificationRead(getDb(), user.id, notificationId),
  );
  return NextResponse.json({ ok: true });
}

export const GET = withUiApiError("GET /api/notifications", GETImpl);
export const POST = withUiApiError("POST /api/notifications", POSTImpl);
