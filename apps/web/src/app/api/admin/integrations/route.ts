import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import {
  credentials,
  listSessions,
  markSessionStatus,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";

export const dynamic = "force-dynamic";

/**
 * §25 «Integrations»: учётные записи интеграций и браузерные сессии.
 *
 * Только `admin`. Секретность: ciphertext/ключи НЕ показываются и не
 * возвращаются — только scope/provider/kind/статус. Статус браузерной сессии
 * админ меняет вручную (§13.2: создание и обновление — только через Admin UI);
 * изменение пишется в audit_log.
 */

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("session.status"),
    sessionId: z.string().uuid(),
    status: z.enum(["active", "expired", "captcha", "login_required", "unknown"]),
    lastError: z.string().max(2000).optional(),
  }),
]);

const SESSION_STATUS_LABELS: Record<string, string> = {
  active: "активна",
  expired: "истекла",
  captcha: "капча",
  login_required: "нужен вход",
  unknown: "неизвестно",
};

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const [creds, sessions] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const creds = await db
      .select({
        id: credentials.id,
        scope: credentials.scope,
        provider: credentials.provider,
        kind: credentials.kind,
        status: credentials.status,
        lastCheckedAt: credentials.lastCheckedAt,
        createdAt: credentials.createdAt,
        projectId: credentials.projectId,
      })
      .from(credentials)
      .where(eq(credentials.workspaceId, user.workspaceId))
      .orderBy(credentials.provider, credentials.createdAt);
    const sessions = await listSessions(db);
    return [creds, sessions] as const;
  });

  // ТОЛЬКО маскированное отображение: никаких ciphertext/ключей.
  const credsView = creds.map((row) => ({
    id: row.id,
    scope: row.scope,
    provider: row.provider,
    kind: row.kind,
    status: row.status,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    projectId: row.projectId,
  }));

  const sessionsView = sessions.map((row) => ({
    id: row.id,
    purpose: row.purpose,
    engine: row.engine,
    projectId: row.projectId,
    status: row.status,
    profilePath: row.profilePath,
    lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
    lastError: row.lastError,
    volumeEncrypted: row.volumeEncrypted,
    createdAt: row.createdAt.toISOString(),
  }));

  return NextResponse.json({
    credentials: credsView,
    sessions: sessionsView,
    statusLabels: SESSION_STATUS_LABELS,
  });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const ip = clientIpFromHeader(request);

  try {
    const { sessionId, status, lastError } = parsed.data;
    await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await markSessionStatus(db, sessionId, status, lastError);
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.session.status",
        target: `browser_session:${sessionId}`,
        ip,
        meta: { status },
      });
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: "internal", detail: message }, { status: 500 });
  }
}
