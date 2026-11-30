import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import { todoTasks, users } from "../schema/index";
import type { Actor } from "./access";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MANUAL_STATUSES = ["open", "in_progress", "done", "ignored"] as const;

export class ActionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionValidationError";
  }
}

export interface ProjectActionPatch {
  status?: (typeof MANUAL_STATUSES)[number];
  assigneeId?: string | null;
  dueDate?: string | null;
  ignoreReason?: string | null;
}

function scopedWorkspace(actor: Actor): string {
  if (!UUID_RE.test(actor.workspaceId) || !UUID_RE.test(actor.userId)
    || currentWorkspaceId() !== actor.workspaceId) {
    throw new ActionValidationError("Action operation requires matching workspace scope");
  }
  return actor.workspaceId;
}

function normalizePatch(patch: ProjectActionPatch): ProjectActionPatch {
  if (Object.keys(patch).length === 0) throw new ActionValidationError("Нужно передать хотя бы одно поле");
  if (patch.status !== undefined && !MANUAL_STATUSES.includes(patch.status)) {
    throw new ActionValidationError("Недопустимый статус действия");
  }
  if (patch.status === "ignored" && !patch.ignoreReason?.trim()) {
    throw new ActionValidationError("Для игнорирования нужна причина");
  }
  if (patch.ignoreReason !== undefined && patch.ignoreReason !== null && patch.ignoreReason.length > 500) {
    throw new ActionValidationError("Причина слишком длинная");
  }
  if (patch.assigneeId !== undefined && patch.assigneeId !== null && !UUID_RE.test(patch.assigneeId)) {
    throw new ActionValidationError("Некорректный assignee");
  }
  if (patch.dueDate !== undefined && patch.dueDate !== null
    && (!/^\d{4}-\d{2}-\d{2}$/u.test(patch.dueDate) || Number.isNaN(Date.parse(`${patch.dueDate}T00:00:00Z`)))) {
    throw new ActionValidationError("Некорректная дата срока");
  }
  return patch;
}

export async function listProjectActions(
  db: Database,
  actor: Actor,
  input: { projectId: string; includeClosed?: boolean; limit?: number },
): Promise<Array<typeof todoTasks.$inferSelect>> {
  scopedWorkspace(actor);
  if (!UUID_RE.test(input.projectId)) throw new ActionValidationError("Некорректный проект");
  const conditions = [eq(todoTasks.projectId, input.projectId)];
  if (!input.includeClosed) conditions.push(inArray(todoTasks.status, ["open", "in_progress"]));
  return db.select().from(todoTasks).where(and(...conditions))
    .orderBy(desc(todoTasks.priority), desc(todoTasks.updatedAt))
    .limit(Math.min(Math.max(input.limit ?? 200, 1), 500));
}

export async function listProjectAssignees(
  db: Database,
  actor: Actor,
): Promise<Array<{ id: string; name: string; email: string }>> {
  const workspaceId = scopedWorkspace(actor);
  return db.select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.workspaceId, workspaceId))
    .orderBy(asc(users.name), asc(users.id))
    .limit(200);
}

export async function updateProjectAction(
  db: Database,
  actor: Actor,
  projectId: string,
  actionId: string,
  patch: ProjectActionPatch,
): Promise<typeof todoTasks.$inferSelect> {
  scopedWorkspace(actor);
  if (!UUID_RE.test(projectId) || !UUID_RE.test(actionId)) {
    throw new ActionValidationError("Некорректный проект или действие");
  }
  const normalized = normalizePatch(patch);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [current] = await tx.select().from(todoTasks)
      .where(and(eq(todoTasks.id, actionId), eq(todoTasks.projectId, projectId)))
      .for("update");
    if (!current) throw new ActionValidationError("Действие не найдено");

    if (normalized.assigneeId) {
      const [assignee] = await tx.select({ id: users.id }).from(users).where(and(
        eq(users.id, normalized.assigneeId),
        eq(users.workspaceId, actor.workspaceId),
      )).limit(1);
      if (!assignee) throw new ActionValidationError("Исполнитель не найден в workspace");
    }

    const status = normalized.status ?? current.status;
    const [updated] = await tx.update(todoTasks).set({
      status,
      assigneeId: normalized.assigneeId === undefined ? current.assigneeId : normalized.assigneeId,
      dueDate: normalized.dueDate === undefined ? current.dueDate : normalized.dueDate,
      ignoreReason: normalized.status === "ignored"
        ? normalized.ignoreReason ?? current.ignoreReason
        : normalized.status === undefined ? current.ignoreReason : null,
      resolvedRun: status === "open" || status === "in_progress" ? null : current.resolvedRun,
      updatedAt: new Date(),
    }).where(and(
      eq(todoTasks.id, actionId),
      eq(todoTasks.projectId, projectId),
    )).returning();
    if (!updated) throw new ActionValidationError("Действие не найдено");
    return updated;
  });
}
