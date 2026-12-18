import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../client";
import { projects, users } from "../schema/index";

/**
 * Fail-closed доступ (§8): чужой project_id → 404, без утечки существования.
 * Все доменные запросы обязаны проходить через эти проверки.
 */

export class NotFoundError extends Error {
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export interface Actor {
  userId: string;
  workspaceId: string;
  role: "user" | "admin";
}

export type ProjectRow = typeof projects.$inferSelect;

/** `id` из URL приходит строкой: на не-uuid Postgres падает при касте. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function assertProjectAccess(
  db: Database,
  actor: Actor,
  projectId: string,
): Promise<ProjectRow> {
  // Идентификатор приходит из URL: на не-uuid Postgres падает при касте в uuid
  // (500 вместо 404). Формат проверяем до запроса.
  if (!UUID_RE.test(projectId)) throw new NotFoundError("Project not found");

  const conditions = [eq(projects.id, projectId)];
  if (actor.role !== "admin") {
    conditions.push(eq(projects.ownerId, actor.userId));
  }
  const rows = await db
    .select()
    .from(projects)
    .where(and(...conditions))
    .limit(1);

  const project = rows[0];
  if (!project || project.workspaceId !== actor.workspaceId) {
    throw new NotFoundError("Project not found");
  }
  return project;
}

export async function listAccessibleProjects(db: Database, actor: Actor): Promise<ProjectRow[]> {
  const conditions = [eq(projects.workspaceId, actor.workspaceId)];
  if (actor.role !== "admin") {
    conditions.push(eq(projects.ownerId, actor.userId));
  }
  return db.select().from(projects).where(and(...conditions));
}

export async function requireAdmin(db: Database, actor: Actor): Promise<void> {  if (actor.role !== "admin") {
    throw new ForbiddenError("Admin role required");
  }
  const rows = await db
    .select({ id: users.id, blockedAt: users.blockedAt, role: users.role })
    .from(users)
    .where(eq(users.id, actor.userId))
    .limit(1);
  if (!rows[0] || rows[0].blockedAt !== null) {
    throw new ForbiddenError("Account is blocked or missing");
  }
}

/** Администраторы для системных уведомлений (drift каталога, §9.9). */
export async function listAdminUsers(
  db: Database,
): Promise<Array<{ id: string; workspaceId: string }>> {
  return db
    .select({ id: users.id, workspaceId: users.workspaceId })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.blockedAt)));
}

/** Блокировка пользователя инвалидирует сессии (§8): проверка при каждом запросе. */
export async function assertUserActive(db: Database, userId: string): Promise<void> {
  const rows = await db
    .select({ blockedAt: users.blockedAt })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.blockedAt)))
    .limit(1);
  if (!rows[0]) {
    throw new ForbiddenError("Account is blocked or missing");
  }
}
