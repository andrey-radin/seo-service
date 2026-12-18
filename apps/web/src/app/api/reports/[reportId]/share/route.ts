import { NextResponse } from "next/server";
import { z } from "zod";
import { uuidSchema } from "@seo/shared";
import {
  NotFoundError,
  assertProjectAccess,
  createReportShareLink,
  getReportWithProject,
  listReportShareLinks,
  revokeReportShareLink,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const createSchema = z.object({
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  allowDownload: z.boolean().optional(),
}).strict();

const revokeSchema = z.object({ id: uuidSchema }).strict();

async function accessibleReport(
  workspaceId: string,
  user: { id: string; role: "user" | "admin" },
  reportId: string,
) {
  return withWorkspace(workspaceId, async () => {
    const db = getDb();
    const report = await getReportWithProject(db, reportId);
    if (!report || report.projectId === null) return null;
    try {
      await assertProjectAccess(db, { userId: user.id, workspaceId, role: user.role }, report.projectId);
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
    return report;
  });
}

async function GETImpl(
  _request: Request,
  { params }: { params: Promise<{ reportId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { reportId } = await params;
  if (!uuidSchema.safeParse(reportId).success) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }
  const report = await accessibleReport(user.workspaceId, user, reportId);
  if (!report) return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  const links = await withWorkspace(user.workspaceId, () =>
    listReportShareLinks(getDb(), { reportId }),
  );
  return NextResponse.json({ links }, { headers: NO_STORE });
}

async function POSTImpl(
  request: Request,
  { params }: { params: Promise<{ reportId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { reportId } = await params;
  if (!uuidSchema.safeParse(reportId).success) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const report = await accessibleReport(user.workspaceId, user, reportId);
  if (!report || report.path === null) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }
  const days = parsed.data.expiresInDays === undefined ? 7 : parsed.data.expiresInDays;
  const expiresAt = days === null ? null : new Date(Date.now() + days * 86_400_000);
  const created = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const result = await createReportShareLink(db, {
      workspaceId: user.workspaceId,
      reportId,
      createdBy: user.id,
      expiresAt,
      allowDownload: parsed.data.allowDownload ?? true,
    });
    await writeAuditLog(db, {
      userId: user.id,
      action: "share_link.create",
      target: `report:${reportId}`,
      ip: clientIpFromHeader(request),
      meta: {
        shareLinkId: result.link.id,
        expiresAt: result.link.expiresAt,
        allowDownload: result.link.allowDownload,
      },
    });
    return result;
  });
  return NextResponse.json(
    {
      token: created.token,
      shareLink: created.link,
      path: `/api/share/${created.token}`,
    },
    { status: 201, headers: NO_STORE },
  );
}

async function DELETEImpl(
  request: Request,
  { params }: { params: Promise<{ reportId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { reportId } = await params;
  if (!uuidSchema.safeParse(reportId).success) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }
  const parsed = revokeSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const report = await accessibleReport(user.workspaceId, user, reportId);
  if (!report) return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  const revoked = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const link = await revokeReportShareLink(db, { id: parsed.data.id, reportId });
    if (!link) return null;
    await writeAuditLog(db, {
      userId: user.id,
      action: "share_link.revoke",
      target: `share_link:${link.id}`,
      ip: clientIpFromHeader(request),
      meta: { reportId },
    });
    return link;
  });
  if (!revoked) return NextResponse.json({ error: "Ссылка не найдена" }, { status: 404 });
  return NextResponse.json({ ok: true, shareLink: revoked }, { headers: NO_STORE });
}

export const GET = withUiApiError("GET /api/reports/[reportId]/share", GETImpl);
export const POST = withUiApiError("POST /api/reports/[reportId]/share", POSTImpl);
export const DELETE = withUiApiError("DELETE /api/reports/[reportId]/share", DELETEImpl);
