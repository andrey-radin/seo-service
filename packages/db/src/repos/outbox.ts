import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import { notificationOutbox } from "../schema/index";

export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect;
export type NotificationOutboxStatus = "pending" | "processing" | "sent" | "failed";

export class OutboxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxValidationError";
  }
}

export class OutboxConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxConflictError";
  }
}

/** A delivery error that cannot be fixed by retrying the same event. */
export class PermanentNotificationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PermanentNotificationError";
  }
}

/**
 * Delivery is at-least-once. Implementations must use event.id/dedupeKey as
 * their idempotency boundary because a process can die after the side effect
 * but before the outbox acknowledgement.
 */
export interface NotificationDeliveryPort {
  deliver(event: NotificationOutboxRow, context: { signal: AbortSignal }): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LEASE_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const MAX_PAYLOAD_BYTES = 64 * 1024;

function requireUuid(value: string, field: string): void {
  if (!UUID_RE.test(value)) throw new OutboxValidationError(`${field} must be a UUID`);
}

function workspace(workspaceId: string): string {
  requireUuid(workspaceId, "workspaceId");
  if (currentWorkspaceId() !== workspaceId) {
    throw new OutboxValidationError("Outbox operation requires matching workspace scope");
  }
  return workspaceId;
}

function cleanError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 4_000);
}

function canonicalJson(value: unknown): string {
  const normalize = (entry: unknown): unknown => {
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new OutboxValidationError("Outbox payload numbers must be finite");
      return entry;
    }
    if (Array.isArray(entry)) return entry.map(normalize);
    if (typeof entry === "object" && entry !== null) {
      const prototype = Object.getPrototypeOf(entry);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new OutboxValidationError("Outbox payload must contain only JSON values");
      }
      const record = entry as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, normalize(record[key])]));
    }
    throw new OutboxValidationError("Outbox payload must contain only JSON values");
  };
  try {
    return JSON.stringify(normalize(value));
  } catch (error) {
    if (error instanceof OutboxValidationError) throw error;
    throw new OutboxValidationError("Outbox payload must be serializable JSON");
  }
}

export interface EnqueueNotificationOutboxInput {
  workspaceId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  availableAt?: Date;
}

/**
 * Insert in the caller's transaction. A duplicate key is accepted only when
 * the complete event identity and payload match; silent key reuse is rejected.
 */
export async function enqueueNotificationOutbox(
  db: Database,
  input: EnqueueNotificationOutboxInput,
): Promise<{ event: NotificationOutboxRow; created: boolean }> {
  workspace(input.workspaceId);
  requireUuid(input.aggregateId, "aggregateId");
  if (!input.eventType.trim() || input.eventType.length > 128) {
    throw new OutboxValidationError("eventType must contain 1..128 characters");
  }
  if (!input.aggregateType.trim() || input.aggregateType.length > 64) {
    throw new OutboxValidationError("aggregateType must contain 1..64 characters");
  }
  if (!input.dedupeKey.trim() || input.dedupeKey.length > 512) {
    throw new OutboxValidationError("dedupeKey must contain 1..512 characters");
  }
  if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    throw new OutboxValidationError("Outbox payload must be an object");
  }
  const payloadJson = canonicalJson(input.payload);
  if (Buffer.byteLength(payloadJson, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new OutboxValidationError("Outbox payload exceeds 64 KiB");
  }
  if (input.availableAt !== undefined && !Number.isFinite(input.availableAt.getTime())) {
    throw new OutboxValidationError("availableAt is invalid");
  }

  const inserted = await db.insert(notificationOutbox).values({
    workspaceId: input.workspaceId,
    eventType: input.eventType,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    dedupeKey: input.dedupeKey,
    payload: JSON.parse(payloadJson) as Record<string, unknown>,
    ...(input.availableAt ? { availableAt: input.availableAt } : {}),
  }).onConflictDoNothing({
    target: [notificationOutbox.workspaceId, notificationOutbox.dedupeKey],
  }).returning();
  const created = inserted[0];
  if (created) return { event: created, created: true };

  const [existing] = await db.select().from(notificationOutbox).where(and(
    eq(notificationOutbox.workspaceId, input.workspaceId),
    eq(notificationOutbox.dedupeKey, input.dedupeKey),
  )).limit(1);
  if (!existing) throw new Error("Outbox conflict row disappeared");
  const same = existing.eventType === input.eventType
    && existing.aggregateType === input.aggregateType
    && existing.aggregateId.toLowerCase() === input.aggregateId.toLowerCase()
    && canonicalJson(existing.payload) === payloadJson;
  if (!same) throw new OutboxConflictError("Outbox dedupeKey was already used for another event");
  return { event: existing, created: false };
}

export async function getNotificationOutboxEvent(
  db: Database,
  input: { workspaceId: string; eventId: string },
): Promise<NotificationOutboxRow | null> {
  workspace(input.workspaceId);
  requireUuid(input.eventId, "eventId");
  const [event] = await db.select().from(notificationOutbox).where(and(
    eq(notificationOutbox.id, input.eventId),
    eq(notificationOutbox.workspaceId, input.workspaceId),
  )).limit(1);
  return event ?? null;
}

/** Broker-facing due lookup; claiming remains a separate atomic operation. */
export async function listDueNotificationOutboxEvents(
  db: Database,
  input: { workspaceId: string; now?: Date; limit?: number },
): Promise<NotificationOutboxRow[]> {
  workspace(input.workspaceId);
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new OutboxValidationError("now is invalid");
  return db.select().from(notificationOutbox).where(and(
    eq(notificationOutbox.workspaceId, input.workspaceId),
    sql`(${notificationOutbox.status} = 'pending' OR (${notificationOutbox.status} = 'processing' AND ${notificationOutbox.availableAt} <= ${now}))`,
    sql`${notificationOutbox.availableAt} <= ${now}`,
  )).orderBy(asc(notificationOutbox.availableAt), asc(notificationOutbox.createdAt))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), 500));
}

export function notificationRetryAt(
  now: Date,
  attempt: number,
  baseDelayMs = 30_000,
  maxDelayMs = 15 * 60_000,
): Date {
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(attempt)
    || !Number.isFinite(baseDelayMs) || !Number.isFinite(maxDelayMs)) {
    throw new OutboxValidationError("Invalid retry time");
  }
  const exponent = Math.max(0, Math.min(8, Math.floor(attempt) - 1));
  const base = Math.max(1, Math.floor(baseDelayMs));
  const maximum = Math.max(base, Math.floor(maxDelayMs));
  return new Date(now.getTime() + Math.min(maximum, base * 2 ** exponent));
}

/**
 * One statement atomically dead-letters exhausted expired leases and claims due
 * rows with FOR UPDATE SKIP LOCKED. attempts is incremented at claim time, so a
 * crashed delivery still consumes an attempt. availableAt becomes the lease.
 */
export async function claimNotificationOutbox(
  db: Database,
  input: {
    workspaceId: string;
    eventId?: string;
    now?: Date;
    limit?: number;
    leaseMs?: number;
    maxAttempts?: number;
  },
): Promise<NotificationOutboxRow[]> {
  workspace(input.workspaceId);
  if (input.eventId) requireUuid(input.eventId, "eventId");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new OutboxValidationError("now is invalid");
  const limit = input.eventId ? 1 : Math.min(Math.max(input.limit ?? 100, 1), 500);
  const leaseMs = Math.min(Math.max(input.leaseMs ?? DEFAULT_LEASE_MS, 30_000), 60 * 60_000);
  const maxAttempts = Math.min(Math.max(input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1), 20);
  const leaseUntil = new Date(now.getTime() + leaseMs);
  const eventCondition = input.eventId
    ? sql`AND n.id = ${input.eventId}::uuid`
    : sql``;

  const result = await db.execute<NotificationOutboxRow>(sql`
    WITH exhausted AS (
      SELECT n.id
      FROM notification_outbox n
      WHERE n.workspace_id = ${input.workspaceId}::uuid
        AND n.status = 'processing'
        AND n.available_at <= ${now}
        AND n.attempts >= ${maxAttempts}
      FOR UPDATE SKIP LOCKED
    ), dead AS (
      UPDATE notification_outbox n
      SET status = 'failed',
          processed_at = ${now},
          error = left(coalesce(n.error, 'Notification delivery lease expired after maximum attempts'), 4000)
      FROM exhausted e
      WHERE n.id = e.id
    ), due AS (
      SELECT n.*
      FROM notification_outbox n
      WHERE n.workspace_id = ${input.workspaceId}::uuid
        AND n.status IN ('pending', 'processing')
        AND n.available_at <= ${now}
        AND n.attempts < ${maxAttempts}
        ${eventCondition}
      ORDER BY n.available_at, n.created_at, n.id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE notification_outbox n
    SET status = 'processing',
        attempts = n.attempts + 1,
        available_at = ${leaseUntil},
        processed_at = NULL,
        error = NULL
    FROM due d
    WHERE n.id = d.id
    RETURNING n.id,
      n.workspace_id AS "workspaceId",
      n.event_type AS "eventType",
      n.aggregate_type AS "aggregateType",
      n.aggregate_id AS "aggregateId",
      n.dedupe_key AS "dedupeKey",
      n.payload,
      n.status,
      n.attempts,
      n.available_at AS "availableAt",
      n.processed_at AS "processedAt",
      n.error,
      n.created_at AS "createdAt"
  `);
  return result.rows;
}

export type OutboxAckResult = "acked" | "already_sent" | "not_claimed";
export type OutboxRetryResult = "retry_scheduled" | "dead" | "not_claimed";

export async function ackNotificationOutbox(
  db: Database,
  input: { workspaceId: string; eventId: string; attempt: number; now?: Date },
): Promise<OutboxAckResult> {
  workspace(input.workspaceId);
  requireUuid(input.eventId, "eventId");
  if (!Number.isInteger(input.attempt) || input.attempt < 1) throw new OutboxValidationError("attempt must be a positive integer");
  const now = input.now ?? new Date();
  const updated = await db.update(notificationOutbox).set({
    status: "sent",
    processedAt: now,
    error: null,
  }).where(and(
    eq(notificationOutbox.id, input.eventId),
    eq(notificationOutbox.workspaceId, input.workspaceId),
    eq(notificationOutbox.status, "processing"),
    eq(notificationOutbox.attempts, input.attempt),
  )).returning({ id: notificationOutbox.id });
  if (updated[0]) return "acked";
  const current = await getNotificationOutboxEvent(db, input);
  return current?.status === "sent" ? "already_sent" : "not_claimed";
}

export async function retryNotificationOutbox(
  db: Database,
  input: {
    workspaceId: string;
    eventId: string;
    attempt: number;
    error: unknown;
    permanent?: boolean;
    now?: Date;
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
  },
): Promise<OutboxRetryResult> {
  workspace(input.workspaceId);
  requireUuid(input.eventId, "eventId");
  if (!Number.isInteger(input.attempt) || input.attempt < 1) throw new OutboxValidationError("attempt must be a positive integer");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new OutboxValidationError("now is invalid");
  const maxAttempts = Math.min(Math.max(input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1), 20);
  const dead = input.permanent === true || input.attempt >= maxAttempts;
  const updated = await db.update(notificationOutbox).set({
    status: dead ? "failed" : "pending",
    processedAt: dead ? now : null,
    availableAt: dead ? now : notificationRetryAt(now, input.attempt, input.baseDelayMs, input.maxDelayMs),
    error: cleanError(input.error),
  }).where(and(
    eq(notificationOutbox.id, input.eventId),
    eq(notificationOutbox.workspaceId, input.workspaceId),
    eq(notificationOutbox.status, "processing"),
    eq(notificationOutbox.attempts, input.attempt),
  )).returning({ id: notificationOutbox.id });
  return updated[0] ? dead ? "dead" : "retry_scheduled" : "not_claimed";
}

/** Explicit dead-letter operation used by operators and delivery adapters. */
export async function deadLetterNotificationOutbox(
  db: Database,
  input: { workspaceId: string; eventId: string; attempt: number; error: unknown; now?: Date },
): Promise<OutboxRetryResult> {
  return retryNotificationOutbox(db, { ...input, permanent: true });
}

/** Inspect dead letters without relying on a system/RLS-bypassing read. */
export async function listFailedNotificationOutboxEvents(
  db: Database,
  input: { workspaceId: string; limit?: number },
): Promise<NotificationOutboxRow[]> {
  workspace(input.workspaceId);
  return db.select().from(notificationOutbox).where(and(
    eq(notificationOutbox.workspaceId, input.workspaceId),
    inArray(notificationOutbox.status, ["failed"]),
  )).orderBy(asc(notificationOutbox.processedAt), asc(notificationOutbox.createdAt))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), 500));
}
