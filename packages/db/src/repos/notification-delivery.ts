import { and, eq } from "drizzle-orm";
import type { Severity } from "@seo/shared";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import { contentItems, notifications, publications } from "../schema/index";
import { emitNotification } from "./notifications";
import {
  OutboxConflictError,
  OutboxValidationError,
  PermanentNotificationError,
  type NotificationOutboxRow,
} from "./outbox";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYLOAD_KEYS = new Set(["itemId", "versionId", "targetId", "liveUrl", "prUrl", "error"]);

interface PublicationPayload {
  itemId: string;
  versionId: string;
  targetId: string;
  liveUrl?: string;
  prUrl?: string;
  error?: string;
}

function publicationUrl(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new PermanentNotificationError(`${field} must be a URL`);
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      throw new Error("unsupported URL");
    }
    return url.toString();
  } catch {
    throw new PermanentNotificationError(`${field} must be an HTTP(S) URL without credentials`);
  }
}

function parsePublicationPayload(payload: Record<string, unknown>): PublicationPayload {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || Object.keys(payload).some((key) => !PAYLOAD_KEYS.has(key))) {
    throw new PermanentNotificationError("Publication notification payload is invalid");
  }
  for (const field of ["itemId", "versionId", "targetId"] as const) {
    if (typeof payload[field] !== "string" || !UUID_RE.test(payload[field])) {
      throw new PermanentNotificationError(`Publication notification ${field} is invalid`);
    }
  }
  if (payload.error !== undefined && (typeof payload.error !== "string" || payload.error.length > 4_000)) {
    throw new PermanentNotificationError("Publication notification error is invalid");
  }
  const liveUrl = publicationUrl(payload.liveUrl, "liveUrl");
  const prUrl = publicationUrl(payload.prUrl, "prUrl");
  return {
    itemId: payload.itemId as string,
    versionId: payload.versionId as string,
    targetId: payload.targetId as string,
    ...(liveUrl ? { liveUrl } : {}),
    ...(prUrl ? { prUrl } : {}),
    ...(typeof payload.error === "string" ? { error: payload.error } : {}),
  };
}

export interface PublicationNotificationContent {
  kind: "content.published" | "content.rolled_back" | "content.publication_failed";
  severity: Severity;
  titleRu: string;
  bodyRu: string;
  actionRequired: boolean;
}

/** Pure mapping keeps event vocabulary and Russian UI copy independently testable. */
export function publicationNotificationContent(input: {
  eventType: string;
  payload: Record<string, unknown>;
}): PublicationNotificationContent {
  const payload = parsePublicationPayload(input.payload);
  switch (input.eventType) {
    case "content.published":
      if (!payload.liveUrl) throw new PermanentNotificationError("Published notification requires liveUrl");
      return {
        kind: input.eventType,
        severity: "info",
        titleRu: "Статья опубликована",
        bodyRu: `Live-версия подтверждена: ${payload.liveUrl}`,
        actionRequired: false,
      };
    case "content.rolled_back":
      if (!payload.liveUrl) throw new PermanentNotificationError("Rollback notification requires liveUrl");
      return {
        kind: input.eventType,
        severity: "warning",
        titleRu: "Выполнен откат публикации",
        bodyRu: `Предыдущая live-версия восстановлена: ${payload.liveUrl}`,
        actionRequired: false,
      };
    case "content.publication_failed":
      return {
        kind: input.eventType,
        severity: "critical",
        titleRu: "Публикация завершилась ошибкой",
        bodyRu: payload.error?.trim()
          || "Публикация не завершена. Проверьте историю попыток и повторите release.",
        actionRequired: true,
      };
    default:
      throw new PermanentNotificationError(`Unsupported outbox event type: ${input.eventType}`);
  }
}

/**
 * Durable UI delivery adapter. The publication row lock serializes retries of
 * the same aggregate; notifications.dedupKey stores the outbox event identity,
 * so a crash after INSERT ... pg_notify but before outbox ACK cannot duplicate
 * the UI notification.
 */
export async function deliverPublicationNotification(
  db: Database,
  event: NotificationOutboxRow,
  context: { signal: AbortSignal },
): Promise<{ notificationId: string | null; delivered: boolean }> {
  context.signal.throwIfAborted();
  if (currentWorkspaceId() !== event.workspaceId) {
    throw new OutboxValidationError("Notification delivery requires matching workspace scope");
  }
  if (event.aggregateType !== "publication") {
    throw new PermanentNotificationError("Only publication outbox aggregates have a UI adapter");
  }
  const content = publicationNotificationContent(event);
  const parsed = parsePublicationPayload(event.payload);

  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, event.aggregateId),
      eq(publications.workspaceId, event.workspaceId),
    )).limit(1).for("update");
    if (!publication) throw new OutboxConflictError("Publication notification aggregate no longer exists");
    if (publication.itemId !== parsed.itemId || publication.versionId !== parsed.versionId
      || publication.targetId !== parsed.targetId) {
      throw new OutboxConflictError("Publication notification payload does not match its aggregate");
    }
    const expectedOperation = content.kind === "content.published"
      ? "publish"
      : content.kind === "content.rolled_back"
        ? "rollback"
        : null;
    if (expectedOperation && publication.operation !== expectedOperation) {
      throw new OutboxConflictError("Publication notification event does not match publication operation");
    }

    const [item] = await tx.select().from(contentItems).where(and(
      eq(contentItems.id, publication.itemId),
      eq(contentItems.workspaceId, event.workspaceId),
    )).limit(1);
    if (!item) throw new OutboxConflictError("Publication notification item no longer exists");

    const [existing] = await tx.select({ id: notifications.id }).from(notifications).where(and(
      eq(notifications.userId, publication.requestedBy),
      eq(notifications.dedupKey, event.dedupeKey),
    )).limit(1);
    if (existing) return { notificationId: existing.id, delivered: false };

    const notification = await emitNotification(tx, {
      userId: publication.requestedBy,
      projectId: item.projectId,
      kind: content.kind,
      severity: content.severity,
      titleRu: content.titleRu,
      bodyRu: content.bodyRu,
      entityType: "publication",
      entityId: publication.id,
      actionRequired: content.actionRequired,
      deliveryDedupeKey: event.dedupeKey,
    });
    return { notificationId: notification?.id ?? null, delivered: notification !== null };
  });
}
