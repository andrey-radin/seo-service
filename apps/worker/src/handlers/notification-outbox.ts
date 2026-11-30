import { currentWorkspaceId } from "@seo/db";
import { JobError, errorClassDefinition, uuidSchema } from "@seo/shared";
import { z } from "zod";
import type { Logger } from "../logger";
import type { HandlerResult, JobContext, JobHandler } from "./types";

const deliveryPayloadSchema = z.object({
  workspaceId: uuidSchema,
  eventId: uuidSchema,
}).strict();

export interface NotificationOutboxEvent {
  id: string;
  workspaceId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "sent" | "failed";
  attempts: number;
  availableAt: Date;
  processedAt: Date | null;
  error: string | null;
  createdAt: Date;
}

/** At-least-once delivery: adapters must dedupe on event.id/dedupeKey. */
export interface NotificationDeliveryPort {
  deliver(event: NotificationOutboxEvent, context: { signal: AbortSignal }): Promise<void>;
}

export interface NotificationOutboxHandlerDeps {
  outbox: {
    claim(input: {
      workspaceId: string;
      eventId?: string;
      now?: Date;
      limit?: number;
      maxAttempts?: number;
    }): Promise<NotificationOutboxEvent[]>;
    ack(input: { workspaceId: string; eventId: string; attempt: number }): Promise<"acked" | "already_sent" | "not_claimed">;
    retry(input: {
      workspaceId: string;
      eventId: string;
      attempt: number;
      error: unknown;
      permanent?: boolean;
      maxAttempts?: number;
    }): Promise<"retry_scheduled" | "dead" | "not_claimed">;
  };
  deliver: NotificationDeliveryPort["deliver"];
  now?: () => Date;
  maxAttempts?: number;
  limit?: number;
}

export interface NotificationOutboxRunInput {
  workspaceId: string;
  now: Date;
  signal?: AbortSignal;
  isCancelled: () => boolean | Promise<boolean>;
  log: Pick<Logger, "info" | "warn" | "error">;
}

export interface NotificationOutboxTickResult {
  claimed: number;
  delivered: number;
  retried: number;
  dead: number;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function permanentDeliveryError(error: unknown): boolean {
  if (error instanceof JobError) return !errorClassDefinition(error.code).retryable;
  if (error instanceof z.ZodError) return true;
  return error instanceof Error && (
    error.name === "PermanentNotificationError"
    || error.name === "OutboxValidationError"
    || error.name === "OutboxConflictError"
  );
}

function maxAttemptsOf(deps: NotificationOutboxHandlerDeps): number {
  return Math.min(Math.max(deps.maxAttempts ?? 5, 1), 20);
}

async function cancellationRequested(input: NotificationOutboxRunInput): Promise<boolean> {
  return Boolean(input.signal?.aborted) || await input.isCancelled();
}

function assertClaimedEvent(event: NotificationOutboxEvent, workspaceId: string): void {
  if (event.workspaceId !== workspaceId || event.status !== "processing") {
    throw new JobError("provider_error", "Outbox claim returned an invalid event");
  }
}

async function deliverClaimedEvent(
  deps: NotificationOutboxHandlerDeps,
  event: NotificationOutboxEvent,
  input: NotificationOutboxRunInput,
): Promise<"delivered" | "retried" | "dead"> {
  const maxAttempts = maxAttemptsOf(deps);
  try {
    await deps.deliver(event, { signal: input.signal ?? new AbortController().signal });
  } catch (error) {
    if (await cancellationRequested(input) || (error instanceof JobError && error.code === "cancelled")) {
      const result = await deps.outbox.retry({
        workspaceId: input.workspaceId,
        eventId: event.id,
        attempt: event.attempts,
        error,
        maxAttempts,
      });
      if (result === "not_claimed") {
        input.log.warn("notification lease changed during cancellation", { eventId: event.id, attempt: event.attempts });
      }
      throw new JobError("cancelled", "notification_deliver cancelled");
    }

    const permanent = permanentDeliveryError(error);
    const result = await deps.outbox.retry({
      workspaceId: input.workspaceId,
      eventId: event.id,
      attempt: event.attempts,
      error,
      permanent,
      maxAttempts,
    });
    if (result === "not_claimed") {
      // Another worker owns a newer attempt. Its idempotency boundary handles
      // the possible duplicate side effect; do not steal its lease.
      input.log.warn("notification lease changed during delivery failure", {
        eventId: event.id,
        attempt: event.attempts,
      });
    } else if (result === "dead") {
      input.log.error("notification delivery dead-lettered", {
        eventId: event.id,
        dedupeKey: event.dedupeKey,
        eventType: event.eventType,
        attempt: event.attempts,
        permanent,
        error: reasonOf(error),
      });
    } else {
      input.log.warn("notification delivery scheduled for retry", {
        eventId: event.id,
        dedupeKey: event.dedupeKey,
        attempt: event.attempts,
        error: reasonOf(error),
      });
    }
    // Retry/dead state is durable; a queue retry would only create noise.
    return result === "dead" ? "dead" : "retried";
  }

  const ack = await deps.outbox.ack({ workspaceId: input.workspaceId, eventId: event.id, attempt: event.attempts });
  if (ack === "not_claimed") {
    input.log.warn("notification acknowledgement lost lease race", { eventId: event.id, attempt: event.attempts });
  }
  return "delivered";
}

/** Process one explicit event; shared by queue callbacks and diagnostics. */
export async function processNotificationOutboxEvent(
  deps: NotificationOutboxHandlerDeps,
  input: NotificationOutboxRunInput & { eventId: string },
): Promise<"empty" | "delivered" | "retried" | "dead"> {
  if (await cancellationRequested(input)) throw new JobError("cancelled", "notification_deliver cancelled");
  const [event] = await deps.outbox.claim({
    workspaceId: input.workspaceId,
    eventId: input.eventId,
    now: input.now,
    maxAttempts: maxAttemptsOf(deps),
  });
  // Missing, sent, failed, currently leased by another worker, or not yet due.
  // Duplicate callbacks are therefore harmless.
  if (!event) return "empty";
  if (event.id !== input.eventId) throw new JobError("provider_error", "Outbox claim returned another event");
  assertClaimedEvent(event, input.workspaceId);
  return deliverClaimedEvent(deps, event, input);
}

/** Durable batch recovery used by the service-worker maintenance timer. */
export async function processNotificationOutboxTick(
  deps: NotificationOutboxHandlerDeps,
  input: NotificationOutboxRunInput & { limit?: number },
): Promise<NotificationOutboxTickResult> {
  if (await cancellationRequested(input)) throw new JobError("cancelled", "notification_deliver cancelled");
  const limit = Math.min(Math.max(input.limit ?? deps.limit ?? 100, 1), 500);
  const events = await deps.outbox.claim({
    workspaceId: input.workspaceId,
    now: input.now,
    limit,
    maxAttempts: maxAttemptsOf(deps),
  });
  const result: NotificationOutboxTickResult = { claimed: events.length, delivered: 0, retried: 0, dead: 0 };
  for (const event of events) {
    if (await cancellationRequested(input)) throw new JobError("cancelled", "notification_deliver cancelled");
    assertClaimedEvent(event, input.workspaceId);
    const outcome = await deliverClaimedEvent(deps, event, input);
    if (outcome === "delivered") result.delivered += 1;
    else if (outcome === "dead") result.dead += 1;
    else result.retried += 1;
  }
  return result;
}

async function assertDeliveryContext(ctx: JobContext, workspaceId: string): Promise<void> {
  if (ctx.job.lane !== "service") throw new JobError("validation", "notification_deliver requires service lane");
  if (currentWorkspaceId() !== workspaceId || await ctx.queue.getWorkspaceId(ctx.job.runId) !== workspaceId) {
    throw new JobError("no_rights", "notification_deliver workspace does not match broker/tenant scope");
  }
}

export function createNotificationOutboxHandler(deps: NotificationOutboxHandlerDeps): JobHandler {
  return {
    id: "notification_outbox",
    kinds: ["notification_deliver"],
    async handle(ctx: JobContext): Promise<HandlerResult> {
      const parsed = deliveryPayloadSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", "notification_deliver: strict payload { workspaceId, eventId } required");
      }
      const { workspaceId, eventId } = parsed.data;
      await assertDeliveryContext(ctx, workspaceId);
      await processNotificationOutboxEvent(deps, {
        workspaceId,
        eventId,
        now: (deps.now ?? (() => new Date()))(),
        signal: ctx.signal,
        isCancelled: () => ctx.queue.isCancelRequested(ctx.job.id),
        log: ctx.log,
      });
      return { completeness: 1 };
    },
  };
}
