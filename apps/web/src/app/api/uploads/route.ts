import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * Патч v3.8.1 §5: загрузка файла логов AI-ботов для инструмента ai_bot_logs.
 * Файл кладётся в UPLOAD_DIR/ai-bot-logs и возвращается абсолютный путь —
 * worker читает его с диска. Только авторизованные пользователи, только
 * .log/.gz (§28.8: белый список расширений), лимит 100 МБ: большие логи
 * кладутся на сервер админом и указываются путём вручную.
 */

const ALLOWED_EXTENSIONS = [".log", ".gz"] as const;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return badRequest("Файл не передан (multipart поле file)");
  }
  const rawName = file.name || "access.log";
  const extension = rawName.toLowerCase().endsWith(".gz")
    ? ".gz"
    : path.extname(rawName).toLowerCase();
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(extension)) {
    return badRequest("Поддерживаются только файлы .log и .gz");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return badRequest(`Файл больше 100 МБ — положите его на сервер и укажите путь вручную`);
  }
  if (file.size === 0) {
    return badRequest("Файл пустой");
  }

  const dir = path.join(path.resolve(serverEnv().UPLOAD_DIR), "ai-bot-logs");
  await mkdir(dir, { recursive: true });
  // Имя очищается от всего, кроме безопасных символов: путь из пользовательского
  // ввода не должен выйти за пределы каталога загрузок.
  const safeName = path
    .basename(rawName)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(-120);
  const target = path.join(dir, `${Date.now()}-${safeName}`);
  await writeFile(target, Buffer.from(await file.arrayBuffer()));

  return NextResponse.json({ path: target, size: file.size });
}

export const POST = withUiApiError("POST /api/uploads", POSTImpl);
