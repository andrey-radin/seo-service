import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { createImportFile } from "@seo/db";
import { getDb } from "@/lib/db";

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

export async function POST(request: Request) {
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
  if (!(ALLOWED as readonly string[]).includes(extension)) {
    return bad("Поддерживаются .csv, .tsv, .txt");
  }
  if (file.size === 0 || file.size > MAX_BYTES) return bad("Файл пуст или больше 50 МБ");

  const dir = path.join(path.resolve(serverEnv().UPLOAD_DIR), "imports");
  await mkdir(dir, { recursive: true });
  const safeName = path
    .basename(file.name)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(-120);
  const target = path.join(dir, `${Date.now()}-${safeName}`);
  await writeFile(target, Buffer.from(await file.arrayBuffer()));

  const importFileId = await createImportFile(getDb(), {
    projectId,
    kind,
    originalName: file.name,
    path: target,
    createdBy: user.id,
  });
  return NextResponse.json({ importFileId, originalName: file.name, size: file.size });
}
