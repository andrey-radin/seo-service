import { NextResponse } from "next/server";
import { listAuditLog } from "@seo/db";
import { getDb, withSystem } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §25 «Audit»: журнал административных действий.
 *
 * Только `admin`. Read-only: журнал нельзя чистить/править из UI — это
 * целостность аудита. Секретов в журнале нет (он туда и не пишется).
 */
async function GETImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? undefined;
  const limitRaw = Number(url.searchParams.get("limit") ?? 100);
  const entries = await withSystem(() => listAuditLog(getDb(), {
    limit: Number.isFinite(limitRaw) ? limitRaw : 100,
    action,
  }));

  return NextResponse.json({
    entries: entries.map((entry) => ({
      id: entry.id,
      userId: entry.userId,
      action: entry.action,
      target: entry.target,
      ip: entry.ip,
      meta: entry.meta,
      createdAt: entry.createdAt.toISOString(),
    })),
  });
}

export const GET = withUiApiError("GET /api/admin/audit", GETImpl);
