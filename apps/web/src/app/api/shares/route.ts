import { NextResponse } from "next/server";
import { z } from "zod";
import {
  SUPPORTED_SHARE_TARGETS,
  createShareLink,
  listShareLinks,
  revokeShareLink,
} from "@seo/db";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { writeAuditLog } from "@seo/db";
import { clientIpFromHeader } from "@/lib/client-ip";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  targetType: z.enum(SUPPORTED_SHARE_TARGETS),
  targetId: z.string().uuid(),
  password: z.string().trim().min(1).max(128).optional(),
  allowDownload: z.boolean().default(false),
  ttlMs: z.number().int().min(1).max(2_592_000_000).optional(),
});

const revokeSchema = z.object({ id: z.string().uuid() });

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const links = await listShareLinks(getDb(), {
    workspaceId: user.workspaceId,
    userId: user.id,
    role: user.role,
  });
  return NextResponse.json({ links }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid", issues: parsed.error.issues }, { status: 400 });
  }

  const db = getDb();
  const body = parsed.data;
  const created = await createShareLink(db, {
    workspaceId: user.workspaceId,
    createdBy: user.id,
    targetType: body.targetType,
    targetId: body.targetId,
    password: body.password ?? null,
    allowDownload: body.allowDownload,
    ttlMs: body.ttlMs,
  });

  if (!created.token) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  await writeAuditLog(db, {
    userId: user.id,
    action: "share.create",
    target: `share:${created.key.id}`,
    ip: clientIpFromHeader(request),
    meta: {
      targetType: body.targetType,
      targetId: body.targetId,
      hasPassword: Boolean(body.password),
      allowDownload: body.allowDownload,
    },
  });

  // `token` — единственное место, где секрет покидает сервер.
  return NextResponse.json(
    { ok: true, token: created.token, link: created.link, key: created.key },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = revokeSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  const db = getDb();
  const revoked = await revokeShareLink(db, {
    workspaceId: user.workspaceId,
    id: parsed.data.id,
    userId: user.role === "admin" ? undefined : user.id,
  });
  if (!revoked) {
    return NextResponse.json({ error: "Ссылка не найдена." }, { status: 404 });
  }

  await writeAuditLog(db, {
    userId: user.id,
    action: "share.revoke",
    target: `share:${revoked.id}`,
    ip: clientIpFromHeader(request),
  });
  return NextResponse.json({ ok: true, key: revoked });
}
