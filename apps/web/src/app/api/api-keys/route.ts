import { NextResponse } from "next/server";
import { z } from "zod";
import {
  API_KEY_SCOPES,
  DEFAULT_API_KEY_RATE_LIMIT,
  MAX_API_KEY_RATE_LIMIT,
  MIN_API_KEY_RATE_LIMIT,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §26 (F6): управление ключами REST API v1 из UI/сессии.
 *
 * Секрет возвращается ровно один раз в POST-ответе. В списке — только prefix,
 * права, лимит и время последнего использования. Не-админ видит и отзывает
 * только свои ключи; админ — ключи workspace. Блокировка пользователя
 * отдельно отключает его ключи (`admin/users`).
 */

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  rateLimit: z
    .number()
    .int()
    .min(MIN_API_KEY_RATE_LIMIT)
    .max(MAX_API_KEY_RATE_LIMIT)
    .default(DEFAULT_API_KEY_RATE_LIMIT),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).default(["read"]),
});

const revokeSchema = z.object({
  id: z.string().uuid(),
});

const NO_STORE = { "Cache-Control": "no-store" };

async function GETImpl() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const keys = await withWorkspace(user.workspaceId, () =>
    listApiKeys(getDb(), {
      workspaceId: user.workspaceId,
      userId: user.role === "admin" ? undefined : user.id,
    }),
  );

  return NextResponse.json({ keys }, { headers: NO_STORE });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const created = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const key = await createApiKey(db, {
      workspaceId: user.workspaceId,
      userId: user.id,
      name: parsed.data.name,
      rateLimit: parsed.data.rateLimit,
      scopes: parsed.data.scopes,
    });
    await writeAuditLog(db, {
      userId: user.id,
      action: "api_key.create",
      target: `api_key:${key.key.id}`,
      ip: clientIpFromHeader(request),
      meta: {
        prefix: key.key.prefix,
        scopes: key.key.scopes,
        rateLimit: key.key.rateLimit,
      },
    });
    return key;
  });

  // `token` — единственное место, где секрет покидает сервер.
  return NextResponse.json(
    { ok: true, token: created.token, key: created.key },
    { status: 201, headers: NO_STORE },
  );
}

async function DELETEImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = revokeSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  const revoked = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const key = await revokeApiKey(db, {
      workspaceId: user.workspaceId,
      id: parsed.data.id,
      userId: user.role === "admin" ? undefined : user.id,
    });
    if (key) {
      await writeAuditLog(db, {
        userId: user.id,
        action: "api_key.revoke",
        target: `api_key:${key.id}`,
        ip: clientIpFromHeader(request),
        meta: { prefix: key.prefix },
      });
    }
    return key;
  });
  if (!revoked) {
    return NextResponse.json({ error: "Ключ не найден." }, { status: 404 });
  }

  return NextResponse.json({ ok: true, key: revoked }, { headers: NO_STORE });
}

export const GET = withUiApiError("GET /api/api-keys", GETImpl);
export const POST = withUiApiError("POST /api/api-keys", POSTImpl);
export const DELETE = withUiApiError("DELETE /api/api-keys", DELETEImpl);
