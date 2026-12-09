import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { assertProjectAccess, createImportFile, NotFoundError } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * F-T1-01/02: загрузка файла для импорта (CSV/TSV/TXT). Файл кладётся в
 * UPLOAD_DIR/imports, в БД пишется только запись import_files с путём.
 * Клиент получает `importFileId`, который передаётся в форму запуска.
 */

const ALLOWED = [".csv", ".tsv", ".txt"] as const;
const MAX_BYTES = 50 * 1024 * 1024;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return bad("unauthorized", 401);

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const projectId = form?.get("projectId");
  const kind = form?.get("kind");
  if (!(file instanceof File)) return bad("Файл не передан (multipart поле file)");
  if (typeof projectId !== "string" || !/^[0-9a-f-]{36}$/i.test(projectId)) {
    return bad("Нужен projectId (uuid)");
  }
  if (kind !== "topvisor" && kind !== "keywords" && kind !== "urls" && kind !== "generic") {
    return bad("kind: topvisor|keywords|urls|generic");
  }
  const extension = path.extname(file.name).toLowerCase();
  const logFile = kind === "generic" && (extension === ".log" || extension === ".gz");
  if (!(ALLOWED as readonly string[]).includes(extension) && !logFile) {
    return bad("Поддерживаются .csv, .tsv, .txt; для generic также .log, .gz");
  }
  if (file.size === 0 || file.size > MAX_BYTES) return bad("Файл пуст или больше 50 МБ");

  try {
    await withWorkspace(user.workspaceId, () => assertProjectAccess(getDb(), {
      userId: user.id,
      workspaceId: user.workspaceId,
      role: user.role,
    }, projectId));
  } catch (error) {
    if (error instanceof NotFoundError) return bad("Проект не найден", 404);
    throw error;
  }

  const dir = path.join(path.resolve(serverEnv().UPLOAD_DIR), "imports");
  await mkdir(dir, { recursive: true });
  const safeName = path
    .basename(file.name)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(-120);
  const target = path.join(dir, `${randomUUID()}-${safeName}`);
  await writeFile(target, Buffer.from(await file.arrayBuffer()), { flag: "wx" });

  const importFileId = await withWorkspace(user.workspaceId, () =>
    createImportFile(getDb(), {
      projectId,
      kind,
      originalName: file.name,
      path: target,
      createdBy: user.id,
    }),
  );
  return NextResponse.json({ importFileId, originalName: file.name, size: file.size });
}

export const POST = withUiApiError("POST /api/import-files", POSTImpl);
