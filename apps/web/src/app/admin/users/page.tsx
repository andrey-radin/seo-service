import { eq, sql } from "drizzle-orm";
import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { authSessions, users } from "@seo/db";
import { UsersAdminPanel } from "@/components/users-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §25 «Users»: пользователи текущего workspace.
 *
 * Страница только для админа (layout + эта проверка). Данные приходят с
 * сервера, действия — через API /api/admin/users, каждая запись —
 * в audit_log. Блокировка инвалидирует сессии.
 */
export default async function AdminUsersPage() {
  const user = await requireAdmin();
  const { rows, sessionCounts } = await withWorkspace(user.workspaceId, async () => {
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
    return { rows, sessionCounts: Object.fromEntries(sessions.map((s) => [s.userId, s.count])) };
  });

  const usersView = rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as "user" | "admin",
    blockedAt: row.blockedAt ? row.blockedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    sessionCount: sessionCounts[row.id] ?? 0,
  }));

  return (
    <UsersAdminPanel
      currentUserId={user.id}
      initialUsers={usersView}
      workspaceId={user.workspaceId}
    />
  );
}
