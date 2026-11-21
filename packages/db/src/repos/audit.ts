import { desc, eq } from "drizzle-orm";
import type { Database } from "../client";
import { auditLog } from "../schema/index";

/**
 * §5.7/§9.4: журнал действий. Пишем то, что потом спросят при разборе:
 * кто включил обучающуюся модель, кто менял политику, кто выдал доступ.
 * Секретов и содержимого промптов здесь быть не должно.
 */

export interface AuditEntryInput {
  userId: string | null;
  /** Машинное имя действия: `llm.model.enable`, `llm.policy.update`, … */
  action: string;
  /** На что направлено: `llm_model:<id>`, `workspace:<id>`. */
  target: string;
  ip?: string | null;
  meta?: Record<string, unknown>;
}

export async function writeAuditLog(db: Database, input: AuditEntryInput): Promise<void> {
  await db.insert(auditLog).values({
    userId: input.userId,
    action: input.action,
    target: input.target,
    ip: input.ip ?? null,
    meta: input.meta ?? {},
  });
}

export interface AuditEntry {
  id: string;
  userId: string | null;
  action: string;
  target: string;
  ip: string | null;
  meta: Record<string, unknown>;
  createdAt: Date;
}

export async function listAuditLog(
  db: Database,
  options: { limit?: number; action?: string } = {},
): Promise<AuditEntry[]> {
  const query = db.select().from(auditLog).orderBy(desc(auditLog.createdAt));
  const rows = options.action
    ? await query.where(eq(auditLog.action, options.action)).limit(Math.min(options.limit ?? 50, 500))
    : await query.limit(Math.min(options.limit ?? 50, 500));

  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    action: row.action,
    target: row.target,
    ip: row.ip,
    meta: row.meta,
    createdAt: row.createdAt,
  }));
}
