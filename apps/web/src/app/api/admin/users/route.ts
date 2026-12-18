import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, isNull, sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import {
  authAccounts,
  authSessions,
  disableApiKeysForUser,
  users,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §25 «Users»: создание пользователей, блокировка, роли, отзыв сессий.
 *
 * Только `admin`. Ограничения безопасности:
 * - нельзя блокировать/понижать самого себя и последнего активного админа;
 * - блокировка инвалидирует все сессии пользователя и пишется в audit_log;
 * - пароль хешируется better-auth (scrypt), plaintext не хранится и не
 *   возвращается в ответах.
 */

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    name: z.string().min(1).max(120),
    email: z.email(),
    password: z.string().min(12).max(128),
    role: z.enum(["user", "admin"]).default("user"),
  }),
  z.object({
    action: z.literal("block"),
    userId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("unblock"),
    userId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("role"),
    userId: z.string().uuid(),
    role: z.enum(["user", "admin"]),
  }),
  z.object({
    action: z.literal("revoke.sessions"),
    userId: z.string().uuid(),
  }),
]);

type Body = z.infer<typeof bodySchema>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function GETImpl() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const list = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        blockedAt: users.blockedAt,
        createdAt: users.createdAt,
        workspaceId: users.workspaceId,
      })
      .from(users)
      .where(eq(users.workspaceId, user.workspaceId))
      .orderBy(users.createdAt);

    const sessions = await db
      .select({ userId: authSessions.userId, count: sql<number>`count(*)::int` })
      .from(authSessions)
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(eq(users.workspaceId, user.workspaceId))
      .groupBy(authSessions.userId);

    const sessionCounts = Object.fromEntries(sessions.map((s) => [s.userId, s.count]));

    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      blockedAt: row.blockedAt ? row.blockedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      workspaceId: row.workspaceId,
      sessionCount: sessionCounts[row.id] ?? 0,
    }));
  });

  return NextResponse.json({ users: list });
}

async function countActiveAdmins(
  db: ReturnType<typeof getDb>,
  workspaceId: string,
  excludeUserId?: string,
): Promise<number> {
  const conditions: ReturnType<typeof sql>[] = [
    eq(users.workspaceId, workspaceId),
    eq(users.role, "admin"),
    isNull(users.blockedAt),
  ];
  if (excludeUserId) conditions.push(sql`${users.id} <> ${excludeUserId}`);
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(users)
    .where(and(...conditions));
  return rows[0]?.count ?? 0;
}

async function POSTImpl(request: Request) {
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

  return await withWorkspace(user.workspaceId, async () => {
  const db = getDb();
  const ip = clientIpFromHeader(request);

  try {
    const body: Body = parsed.data;

    if (body.action === "create") {
      // Регистрация закрыта (§8): админ (или сам администратор через API)
      // создаёт пользователя в своём workspace.
      if (!UUID_RE.test(user.workspaceId)) {
        return NextResponse.json({ error: "invalid_workspace" }, { status: 400 });
      }
      // E-mail уникален по lower(email): проверяем до вставки, чтобы отдать
      // понятный 409, а не 500 от unique-constraint.
      const exists = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, body.email.trim().toLowerCase()))
        .limit(1);
      if (exists[0]) {
        return NextResponse.json(
          { error: "Пользователь с таким e-mail уже существует. E-mail уникален без учёта регистра." },
          { status: 409 },
        );
      }
      const passwordHash = await hashPassword(body.password);
      const created = await db.transaction(async (tx) => {
        const rows = await tx
          .insert(users)
          .values({
            workspaceId: user.workspaceId,
            email: body.email,
            name: body.name,
            role: body.role,
            emailVerified: true,
          })
          .returning({ id: users.id, email: users.email });

        const createdUser = rows[0];
        if (createdUser) {
          await tx.insert(authAccounts).values({
            id: randomUUID(),
            userId: createdUser.id,
            accountId: createdUser.id,
            providerId: "credential",
            password: passwordHash,
          });
        }
        return createdUser;
      });

      if (!created) {
        return NextResponse.json({ error: "create_failed" }, { status: 500 });
      }
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.user.create",
        target: `user:${created.id}`,
        ip,
        meta: { email: created.email, role: body.role },
      });
      return NextResponse.json({ ok: true, id: created.id });
    }

    if (body.action === "block" || body.action === "unblock") {
      if (body.userId === user.id) {
        return NextResponse.json(
          { error: "Нельзя заблокировать учётную запись, через которую вы вошли." },
          { status: 409 },
        );
      }
      const target = await db
        .select({ id: users.id, role: users.role, blockedAt: users.blockedAt })
        .from(users)
        .where(and(eq(users.id, body.userId), eq(users.workspaceId, user.workspaceId)))
        .limit(1);
      if (!target[0]) {
        return NextResponse.json({ error: "Пользователь не найден." }, { status: 404 });
      }
      if (body.action === "block") {
        if (target[0].role === "admin") {
          const others = await countActiveAdmins(db, user.workspaceId, body.userId);
          if (others < 1) {
            return NextResponse.json(
              { error: "Нельзя заблокировать последнего активного администратора." },
              { status: 409 },
            );
          }
        }
        await db
          .update(users)
          .set({ blockedAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, body.userId));
        // Блокировка инвалидирует сессии и публичные ключи (§8, §25).
        await db.delete(authSessions).where(eq(authSessions.userId, body.userId));
        const keysDisabled = await disableApiKeysForUser(db, body.userId);
        await writeAuditLog(db, {
          userId: user.id,
          action: "admin.user.block",
          target: `user:${body.userId}`,
          ip,
          meta: { keysDisabled },
        });
      } else {
        await db
          .update(users)
          .set({ blockedAt: null, updatedAt: new Date() })
          .where(eq(users.id, body.userId));
        await writeAuditLog(db, {
          userId: user.id,
          action: "admin.user.unblock",
          target: `user:${body.userId}`,
          ip,
        });
      }
      return NextResponse.json({ ok: true });
    }

    if (body.action === "role") {
      if (body.userId === user.id && body.role !== "admin") {
        return NextResponse.json(
          { error: "Нельзя понизить себя: вы заблокируете себе доступ к админке." },
          { status: 409 },
        );
      }
      const target = await db
        .select({ id: users.id, role: users.role, blockedAt: users.blockedAt })
        .from(users)
        .where(and(eq(users.id, body.userId), eq(users.workspaceId, user.workspaceId)))
        .limit(1);
      if (!target[0]) {
        return NextResponse.json({ error: "Пользователь не найден." }, { status: 404 });
      }
      if (target[0].role === "admin" && body.role === "user") {
        const others = await countActiveAdmins(db, user.workspaceId, body.userId);
        if (others < 1) {
          return NextResponse.json(
            { error: "Нельзя понизить последнего активного администратора." },
            { status: 409 },
          );
        }
      }
      await db
        .update(users)
        .set({ role: body.role, updatedAt: new Date() })
        .where(eq(users.id, body.userId));
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.user.role",
        target: `user:${body.userId}`,
        ip,
        meta: { role: body.role },
      });
      return NextResponse.json({ ok: true });
    }

    // revoke.sessions
    if (body.userId === user.id) {
      return NextResponse.json(
        { error: "Нельзя отозвать сессии текущей учётной записи: вы выйдете из системы." },
        { status: 409 },
      );
    }
    const sessions = await db
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(eq(authSessions.userId, body.userId))
      .limit(1);
    await db.delete(authSessions).where(eq(authSessions.userId, body.userId));
    await writeAuditLog(db, {
      userId: user.id,
      action: "admin.user.revoke_sessions",
      target: `user:${body.userId}`,
      ip,
      meta: { sessionsRevoked: sessions.length },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    // Дубликат email (unique по lower(email)) → понятный 409.
    if (/unique/i.test(message) || /duplicate/i.test(message)) {
      return NextResponse.json(
        { error: "Пользователь с таким e-mail уже существует. E-mail уникален без учёта регистра." },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: "internal", detail: message }, { status: 500 });
  }
  });
}

export const GET = withUiApiError("GET /api/admin/users", GETImpl);
export const POST = withUiApiError("POST /api/admin/users", POSTImpl);
