import { NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { uuidSchema } from "@seo/shared";
import { NotFoundError, assertProjectAccess, getReportWithProject } from "@seo/db";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Скачивание файла отчёта (§5.2). Отчёт привязан к запуску → проекту, поэтому
 * перед выдачей проверяем доступ к проекту. Файл отдаётся как attachment.
 * Пути — только те, что записаны воркером в REPORTS_DIR (раскомментировано
 * внутри; валидность проверяется фактом существования файла).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ reportId: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { reportId } = await params;
  if (!uuidSchema.safeParse(reportId).success) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }

  const db = getDb();
  const report = await getReportWithProject(db, reportId);
  if (report === null || report.path === null) {
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }

  if (report.projectId !== null) {
    try {
      await assertProjectAccess(
        db,
        { userId: user.id, workspaceId: user.workspaceId, role: user.role },
        report.projectId,
      );
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
      }
      throw error;
    }
  } else if (report.runId) {
    // Без проекта — отдаём только если юзер до сих пор видит запуск по другим
    // правилам. Для простоты: 404 (отчёт без проекта в UI не должен появляться).
    return NextResponse.json({ error: "Отчёт не найден" }, { status: 404 });
  }

  // Только существующие файлы из каталога отчётов воркера (абсолютный путь).
  const resolved = path.resolve(report.path);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    return NextResponse.json({ error: "Файл отчёта не найден на диске" }, { status: 404 });
  }

  const filename = path.basename(resolved);
  const contentType =
    report.format === "xlsx"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : report.format === "csv"
        ? "text/csv; charset=utf-8"
        : report.format === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : report.format === "pdf"
            ? "application/pdf"
            : "application/octet-stream";

  const headers = new Headers();
  headers.set("Content-Type", contentType);
  headers.set(
    "Content-Disposition",
    `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
  );
  headers.set("Content-Length", String(statSync(resolved).size));

  const stream = createReadStream(resolved);
  return new Response(stream as unknown as BodyInit, { headers });
}
