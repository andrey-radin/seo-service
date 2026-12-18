import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Severity } from "@seo/shared";
import type { Database } from "../client";
import { notificationRules, notifications, runs, users } from "../schema/index";
import { enqueueNotificationOutbox } from "./outbox";

/**
 * Уведомления: центр + SSE (NOTIFY) + дедуп kind+entity+окно. Для внешних
 * каналов (Telegram/SMTP) insert дополнительно ставит события в notification_outbox
 * по одному на канал — дедуп, ретраи и DLQ остаются на outbox.
 */

export const NOTIFICATION_CHANNELS = ["telegram", "smtp"] as const;

function channelPayload(row: typeof notifications.$inferSelect): Record<string, unknown> {
  return {
    notificationId: row.id,
    projectId: row.projectId,
    kind: row.kind,
    severity: row.severity,
    titleRu: row.titleRu.slice(0, 1_000),
    bodyRu: row.bodyRu.slice(0, 4_000),
    entityType: row.entityType,
    entityId: row.entityId,
    actionRequired: row.actionRequired,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

async function enqueueChannelEvents(
  db: Database,
  workspaceId: string,
  row: typeof notifications.$inferSelect,
): Promise<void> {
  const payload = channelPayload(row);
  for (const channel of NOTIFICATION_CHANNELS) {
    await enqueueNotificationOutbox(db, {
      workspaceId,
      eventType: `notification.${channel}`,
      aggregateType: "notification",
      aggregateId: row.id,
      dedupeKey: `notification:${row.id}:${channel}`,
      payload,
    });
  }
}

export interface NotificationInput {
  userId: string;
  projectId?: string | null;
  kind: string;
  severity: Severity;
  titleRu: string;
  bodyRu?: string;
  entityType?: string | null;
  entityId?: string | null;
  actionRequired?: boolean;
  /** Stable delivery identity for at-least-once adapters (for example outbox.dedupeKey). */
  deliveryDedupeKey?: string;
}

export interface NotificationRecord {
  id: string;
  kind: string;
  severity: Severity;
  titleRu: string;
  bodyRu: string;
  projectId: string | null;
  entityType: string | null;
  entityId: string | null;
  actionRequired: boolean;
  readAt: Date | null;
  createdAt: Date;
}

export function dedupKeyFor(input: NotificationInput): string {
  return `${input.kind}:${input.entityType ?? ""}:${input.entityId ?? ""}`;
}

export async function emitNotification(
  db: Database,
  input: NotificationInput,
): Promise<NotificationRecord | null> {
  // Outbox identities are opaque: lookup and persistence must use the exact
  // same value, including otherwise-valid surrounding whitespace.
  const dedupKey = input.deliveryDedupeKey ?? dedupKeyFor(input);
  if (!dedupKey.trim() || dedupKey.length > 512) throw new Error("Notification delivery dedupe key is invalid");

  if (input.kind === "weekly_digest" && input.deliveryDedupeKey) {
    return db.transaction(async (tx) => {
      // Блокируем до проверки ключа: два воркера могут завершить отчёты одновременно.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.userId}:${dedupKey}`}, 0))`);
      return saveNotification(tx, input, dedupKey, true);
    });
  }
  return saveNotification(db, input, dedupKey, false);
}

async function saveNotification(db: Database, input: NotificationInput, dedupKey: string, weekly: boolean) {
  const actor = await db
    .select({ workspaceId: users.workspaceId })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  const workspaceId = actor[0]?.workspaceId;
  if (!workspaceId) return null;

  const rules = await db
    .select()
    .from(notificationRules)
    .where(and(eq(notificationRules.workspaceId, workspaceId), eq(notificationRules.kind, input.kind)))
    .limit(1);
  const rule = rules[0];

  if (rule && !rule.enabled) return null;

  const windowMinutes = rule?.dedupWindowMinutes ?? 0;
  if (weekly) {
    // replaceReport выдаёт новый ID. Обновляем ссылку без повторного сигнала и сброса readAt.
    const updated = await db.update(notifications).set({
      entityId: input.entityId, titleRu: input.titleRu, bodyRu: input.bodyRu ?? "",
    }).where(and(eq(notifications.userId, input.userId), eq(notifications.kind, input.kind),
      eq(notifications.dedupKey, dedupKey))).returning({ id: notifications.id });
    if (updated.length) return null;
  } else if (windowMinutes > 0) {
    const existing = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, input.userId),
          eq(notifications.dedupKey, dedupKey),
          sql`${notifications.createdAt} > now() - (${windowMinutes} || ' minutes')::interval`,
        ),
      )
      .limit(1);
    if (existing[0]) return null;
  }

  const inserted = await db
    .insert(notifications)
    .values({
      userId: input.userId,
      projectId: input.projectId ?? null,
      kind: input.kind,
      severity: input.severity,
      titleRu: input.titleRu,
      bodyRu: input.bodyRu ?? "",
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      actionRequired: rule?.actionRequired ?? input.actionRequired ?? false,
      dedupKey,
    })
    .returning();

  const row = inserted[0];
  if (!row) return null;

  await db.execute(
    sql`SELECT pg_notify('notifications', ${JSON.stringify({ userId: row.userId, id: row.id })})`,
  );
  await enqueueChannelEvents(db, workspaceId, row);

  return {
    id: row.id,
    kind: row.kind,
    severity: row.severity as Severity,
    titleRu: row.titleRu,
    bodyRu: row.bodyRu,
    projectId: row.projectId,
    entityType: row.entityType,
    entityId: row.entityId,
    actionRequired: row.actionRequired,
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

export interface ListNotificationsInput {
  userId: string;
  onlyUnread?: boolean;
  onlyActionRequired?: boolean;
  limit?: number;
}

export async function listNotifications(
  db: Database,
  input: ListNotificationsInput,
): Promise<NotificationRecord[]> {
  const conditions = [eq(notifications.userId, input.userId)];
  if (input.onlyUnread) conditions.push(isNull(notifications.readAt));
  if (input.onlyActionRequired) conditions.push(eq(notifications.actionRequired, true));

  const rows = await db
    .select()
    .from(notifications)
    .where(and(...conditions))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(input.limit ?? 50, 200));

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    severity: row.severity as Severity,
    titleRu: row.titleRu,
    bodyRu: row.bodyRu,
    projectId: row.projectId,
    entityType: row.entityType,
    entityId: row.entityId,
    actionRequired: row.actionRequired,
    readAt: row.readAt,
    createdAt: row.createdAt,
  }));
}

export async function markNotificationRead(
  db: Database,
  userId: string,
  notificationId: string,
): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)));
}

export async function unreadCount(db: Database, userId: string): Promise<number> {
  const result = await db.execute<{ count: string }>(sql`
    SELECT count(*)::text AS count FROM notifications WHERE user_id = ${userId} AND read_at IS NULL
  `);
  return Number(result.rows[0]?.count ?? 0);
}

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "done",
  "partial",
  "failed",
  "cancelled",
]);

const RUN_STATUS_SEVERITY: Record<string, Severity> = {
  done: "info",
  partial: "warning",
  failed: "critical",
  cancelled: "info",
};

const RUN_STATUS_TITLE: Record<string, string> = {
  done: "Запуск завершён",
  partial: "Запуск завершён частично",
  failed: "Запуск завершился с ошибкой",
  cancelled: "Запуск отменён",
};

/** DLQ-уведомление (§6): после max_attempts джоба становится dead. */
export async function notifyJobDead(
  db: Database,
  input: { jobId: string; runId: string; errorClass: string | null },
): Promise<void> {
  const rows = await db
    .select({
      initiatedBy: runs.initiatedBy,
      projectId: runs.projectId,
      toolId: runs.toolId,
      kind: runs.kind,
    })
    .from(runs)
    .where(eq(runs.id, input.runId))
    .limit(1);
  const run = rows[0];
  if (!run) return;

  await emitNotification(db, {
    userId: run.initiatedBy,
    projectId: run.projectId,
    kind: "job_dead",
    severity: "critical",
    titleRu: "Задача не выполнена после всех попыток",
    bodyRu: `Задача ${run.toolId ?? run.kind} помещена в DLQ (error: ${input.errorClass ?? "unknown"}). Проверьте и повторите вручную.`,
    entityType: "job",
    entityId: input.jobId,
    actionRequired: true,
  });
}

/** Одно уведомление на терминальный run (дедуп по entity run/runId). */
export async function notifyRunTerminal(db: Database, runId: string): Promise<void> {
  const rows = await db
    .select({
      status: runs.status,
      initiatedBy: runs.initiatedBy,
      projectId: runs.projectId,
      toolId: runs.toolId,
      kind: runs.kind,
    })
    .from(runs)
    .where(eq(runs.id, runId))
    .limit(1);
  const run = rows[0];
  if (!run) return;
  if (!TERMINAL_RUN_STATUSES.has(run.status)) return;

  const existing = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, run.initiatedBy),
        eq(notifications.entityType, "run"),
        eq(notifications.entityId, runId),
      ),
    )
    .limit(1);
  if (existing[0]) return;

  await emitNotification(db, {
    userId: run.initiatedBy,
    projectId: run.projectId,
    kind: `run_${run.status}`,
    severity: RUN_STATUS_SEVERITY[run.status] ?? "info",
    titleRu: RUN_STATUS_TITLE[run.status] ?? "Запуск завершён",
    bodyRu: `${run.toolId ?? run.kind}: статус ${run.status}.`,
    entityType: "run",
    entityId: runId,
    actionRequired: run.status === "failed",
  });
}
