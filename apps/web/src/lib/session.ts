import { eq } from "drizzle-orm";
import { users } from "@seo/db";
import { getAuth } from "./auth";
import { getDb } from "./db";
import { redirect } from "next/navigation";

/**
 * Сессия → пользователь БД. Роль/workspace берём из нашей таблицы: better-auth
 * не знает про workspace и блокировки.
 */

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
  workspaceId: string;
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  let auth;
  try {
    auth = getAuth();
  } catch {
    return null;
  }

  const { headers } = await import("next/headers");
  const session = await auth.api.getSession({ headers: await headers() });
  const userId = session?.user?.id;
  if (!userId) return null;

  const rows = await getDb()
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      workspaceId: users.workspaceId,
      blockedAt: users.blockedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const row = rows[0];
  if (!row || row.blockedAt) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "admin" ? "admin" : "user",
    workspaceId: row.workspaceId,
  };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "admin") redirect("/");
  return user;
}

export function isAdmin(user: SessionUser): boolean {
  return user.role === "admin";
}
