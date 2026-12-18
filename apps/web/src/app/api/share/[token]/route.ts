import { NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import {
  consumeDbRateLimit,
  findActiveReportShareLink,
  getReportWithProject,
  hashShareToken,
  hashedRateLimitKey,
  isShareToken,
  recordShareLinkView,
  resolveShareLinkWorkspace,
} from "@seo/db";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { isInsideReportsRoot } from "@/lib/reports-dir";
import { clientIpFromHeader } from "@/lib/client-ip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SHARE_RATE_LIMIT = 60;

function notFound(): NextResponse {
  return NextResponse.json(
    { error: "Ссылка недействительна" },
    { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}

function contentTypeOf(format: string): string {
  if (format === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (format === "csv") return "text/csv; charset=utf-8";
  if (format === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (format === "pdf") return "application/pdf";
  return "application/octet-stream";
}



export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  if (!isShareToken(token)) return notFound();
  const tokenHash = hashShareToken(token);
  const ip = clientIpFromHeader(request);
  // Общий счётчик в PostgreSQL: лимит един для всех web-инстансов.
  const decision = await consumeDbRateLimit(getDb(), {
    key: hashedRateLimitKey("share", `${tokenHash}:${ip ?? "unknown"}`),
    limit: SHARE_RATE_LIMIT,
  });
  if (!decision.allowed) {
    return NextResponse.json(
      { error: "Слишком много запросов" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(decision.retryAfterSeconds),
        },
      },
    );
  }

  const workspaceId = await withSystem(() =>
    resolveShareLinkWorkspace(getDb(), tokenHash),
  );
  if (!workspaceId) return notFound();

  const resolved = await withWorkspace(workspaceId, async () => {
    const db = getDb();
    const link = await findActiveReportShareLink(db, { tokenHash });
    if (!link || !link.allowDownload) return null;
    const report = await getReportWithProject(db, link.reportId);
    if (!report || report.path === null) return null;
    if (!isInsideReportsRoot(report.path)) return null;
    if (!existsSync(report.path) || !statSync(report.path).isFile()) return null;
    await recordShareLinkView(db, {
      linkId: link.id,
      ip,
      userAgent: request.headers.get("user-agent"),
    });
    return report;
  });
  if (!resolved) return notFound();

  const resolvedPath = path.resolve(resolved.path!);
  const filename = path.basename(resolvedPath).replace(/[^A-Za-z0-9._-]/g, "_");
  const headers = new Headers();
  headers.set("Content-Type", contentTypeOf(resolved.format));
  headers.set("Content-Disposition", `attachment; filename="${filename}"`);
  headers.set("Content-Length", String(statSync(resolvedPath).size));
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  const stream = createReadStream(resolvedPath);
  return new Response(stream as unknown as BodyInit, { headers });
}
