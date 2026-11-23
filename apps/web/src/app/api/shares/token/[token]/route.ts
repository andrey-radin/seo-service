import { NextResponse } from "next/server";
import { checkSharePassword } from "@seo/db";
import { getDb } from "@/lib/db";
import { clientIpFromHeader } from "@/lib/client-ip";

export const dynamic = "force-dynamic";

/**
 * Публичный доступ по токену. Пароль — POST-параметр `{ "password": "..." }`.
 * Без пароля GET-ответ засчитывает просмотр и отдаёт контент; с паролем
 * неверный — 404 (без раскрытия причины), верный — контент + просмотр.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const published = await checkSharePassword(
    getDb(),
    token,
    null,
    clientIpFromHeader(request),
    request.headers.get("user-agent"),
  );
  if (!published) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({
    data: {
      key: published.key,
      target: published.target,
      requiresPassword: published.passwordOk !== null,
    },
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = typeof body?.password === "string" ? body.password : null;

  const published = await checkSharePassword(
    getDb(),
    token,
    password,
    clientIpFromHeader(request),
    request.headers.get("user-agent"),
  );
  if (!published || published.passwordOk !== true) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({
    data: { key: published.key, target: published.target, requiresPassword: false },
  });
}
