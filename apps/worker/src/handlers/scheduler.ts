import {
  CreditsExhaustedError,
  EnqueueValidationError,
  ForbiddenError,
  MaintenanceError,
  NotFoundError,
  ScheduleConflictError,
  currentWorkspaceId,
} from "@seo/db";
import {
  JobError,
  contentScheduleSnapshotSchema,
  errorClassDefinition,
  frozenPipelinePlanSchema,
  uuidSchema,
  type EnqueueRunInput,
  type FrozenPipelinePlan,
  type ScheduleKind,
} from "@seo/shared";
import { z } from "zod";
import type { Logger } from "../logger";
import type { HandlerResult, JobContext, JobHandler } from "./types";

const tickPayloadSchema = z.object({ workspaceId: uuidSchema }).strict();

export interface ScheduledOccurrence {
  occurrenceId: string;
  scheduleId: string;
  workspaceId: string;
  projectId: string;
  itemId: string | null;
  kind: ScheduleKind;
  payload: Record<string, unknown>;
  cron: string;
  timezone: string;
  scheduledAt: Date;
  idempotencyKey: string;
  createdBy: string;
  creatorRole: "user" | "admin";
  failureCount: number;
}

/** Narrow injected ports keep WorkerQueue unchanged and make recovery testable. */
export interface SchedulerHandlerDeps {
  claim(input: { workspaceId: string; now?: Date; limit?: number }): Promise<ScheduledOccurrence[]>;
  enqueue(input: { occurrence: ScheduledOccurrence; run: EnqueueRunInput }): Promise<{ runId: string }>;
  markEnqueued(input: { workspaceId: string; occurrenceId: string; runId: string }): Promise<boolean>;
  retry(input: { workspaceId: string; occurrenceId: string; error: unknown; retryAt?: Date }): Promise<boolean>;
  fail(input: { workspaceId: string; occurrenceId: string; error: unknown }): Promise<boolean>;
  now?: () => Date;
  limit?: number;
  retryBaseMs?: number;
  maxEnqueueAttempts?: number;
}

export interface ScheduleTickRunInput {
  workspaceId: string;
  now: Date;
  attempt: number;
  signal?: AbortSignal;
  isCancelled: () => boolean | Promise<boolean>;
  log: Pick<Logger, "info" | "warn" | "error">;
}

export interface ScheduleTickRunResult {
  claimed: number;
  enqueued: number;
  failed: number;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function retryAt(now: Date, attempt: number, baseMs: number): Date {
  const exponent = Math.max(0, Math.min(8, attempt - 1));
  return new Date(now.getTime() + Math.min(15 * 60_000, baseMs * 2 ** exponent));
}

function permanentEnqueueError(error: unknown): boolean {
  if (error instanceof z.ZodError
    || error instanceof EnqueueValidationError || error instanceof CreditsExhaustedError
    || error instanceof NotFoundError
    || error instanceof ForbiddenError || error instanceof ScheduleConflictError) return true;
  if (error instanceof MaintenanceError) return false;
  if (error instanceof JobError) return !errorClassDefinition(error.code).retryable;
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
  if (["23505", "42501"].includes(code)) return true;
  return false;
}

function invalidSchedule(message: string): JobError {
  return new JobError("validation", `scheduled run snapshot: ${message}`);
}

/**
 * Consume the immutable enqueueRun snapshot created when the schedule was
 * authorized. The worker never rebuilds a plan with newer pipeline defaults.
 */
export function buildScheduledRun(occurrence: ScheduledOccurrence): {
  run: EnqueueRunInput;
  plan: FrozenPipelinePlan;
} {
  const envelope = contentScheduleSnapshotSchema.safeParse(occurrence.payload);
  if (!envelope.success) throw invalidSchedule("strict { schemaVersion: 1, run } payload required");
  const run = envelope.data.run;
  if (run.projectId !== occurrence.projectId || run.initiatedBy !== occurrence.createdBy) {
    throw invalidSchedule("projectId/initiatedBy do not match the schedule claim");
  }

  let planCandidate: unknown;
  const operational =
    occurrence.kind === "monitoring" ||
    occurrence.kind === "neuro_monitoring" ||
    occurrence.kind === "digest_weekly";
  if (run.kind === "pipeline") {
    planCandidate = run.manifest.pipelinePlan;
    const allowedTools = [`pipeline:${occurrence.kind}`];
    if (!run.toolId || !allowedTools.includes(run.toolId)) {
      throw invalidSchedule("pipeline toolId does not match schedule kind");
    }
  } else if (run.kind === "tool") {
    if (operational) {
      throw invalidSchedule("operational schedules require a frozen pipeline run");
    }
    if (run.units.length !== 1 || run.units[0]?.kind !== "pipeline_orchestrator") {
      throw invalidSchedule("tool schedule must freeze exactly one pipeline_orchestrator unit");
    }
    planCandidate = run.units[0].payload.plan;
    const allowedTools = occurrence.kind === "content_produce"
      ? ["content_produce", "content_refresh"]
      : ["content_release"];
    if (!run.toolId || !allowedTools.includes(run.toolId)) {
      throw invalidSchedule("toolId does not match schedule kind");
    }
    if (run.units[0].payload.templateId !== occurrence.kind) {
      throw invalidSchedule("orchestrator templateId does not match schedule kind");
    }
  } else {
    throw invalidSchedule("only frozen pipeline/tool schedules are supported");
  }

  const parsedPlan = frozenPipelinePlanSchema.safeParse(planCandidate);
  if (!parsedPlan.success) throw invalidSchedule("frozen pipeline plan is invalid");
  const plan = parsedPlan.data;
  if (plan.templateId !== occurrence.kind) {
    throw invalidSchedule("frozen plan templateId does not match schedule kind");
  }
  if (plan.context.projectId !== occurrence.projectId) {
    throw invalidSchedule("frozen plan projectId does not match the schedule claim");
  }
  if (operational && occurrence.itemId !== null) {
    throw invalidSchedule("operational schedules must not target a content item");
  }
  const input = plan.input;
  if (occurrence.kind === "content_produce") {
    const sourceVersion = uuidSchema.safeParse(input.refreshFromVersionId);
    if (
      !occurrence.itemId
      || typeof input.contentId !== "string"
      || !sourceVersion.success
      || typeof input.refreshReason !== "string"
      || input.refreshReason.trim().length === 0
      || input.refreshReason.length > 4_000
    ) {
      throw invalidSchedule("content_produce schedules require complete refresh lineage");
    }
  }
  if (input.projectId !== undefined && input.projectId !== occurrence.projectId) {
    throw invalidSchedule("frozen plan input.projectId does not match the schedule claim");
  }
  if (input.contentId !== undefined) {
    const contentId = uuidSchema.safeParse(input.contentId);
    if (!contentId.success) throw invalidSchedule("frozen plan input.contentId must be a UUID");
    if (occurrence.itemId && contentId.data !== occurrence.itemId) {
      throw invalidSchedule("frozen plan contentId does not match the scheduled item");
    }
  }
  if (occurrence.kind === "content_release" && (!occurrence.itemId || input.contentId !== occurrence.itemId)) {
    throw invalidSchedule("release snapshot must target the scheduled content item");
  }
  return { run, plan };
}

async function assertTickContext(ctx: JobContext, workspaceId: string): Promise<void> {
  if (ctx.job.lane !== "service") throw new JobError("validation", "schedule_tick requires service lane");
  if (currentWorkspaceId() !== workspaceId || await ctx.queue.getWorkspaceId(ctx.job.runId) !== workspaceId) {
    throw new JobError("no_rights", "schedule_tick workspace does not match broker/tenant scope");
  }
}

/** Shared by durable queue jobs and the service-worker recovery timer. */
export async function processScheduleTick(
  deps: SchedulerHandlerDeps,
  input: ScheduleTickRunInput,
): Promise<ScheduleTickRunResult> {
  const retryBaseMs = Math.max(1_000, deps.retryBaseMs ?? 30_000);
  const maxEnqueueAttempts = Math.min(Math.max(deps.maxEnqueueAttempts ?? 5, 1), 20);
  const limit = Math.min(Math.max(deps.limit ?? 100, 1), 500);
  const cancelled = async (): Promise<boolean> => Boolean(input.signal?.aborted) || await input.isCancelled();
  if (await cancelled()) throw new JobError("cancelled", "schedule_tick cancelled");
  const occurrences = await deps.claim({ workspaceId: input.workspaceId, now: input.now, limit });
  const result: ScheduleTickRunResult = { claimed: occurrences.length, enqueued: 0, failed: 0 };

  for (const occurrence of occurrences) {
    if (occurrence.workspaceId !== input.workspaceId) {
      throw new JobError("no_rights", "Schedule claim returned another workspace");
    }
    // Leave the durable claim untouched. Lease recovery can reclaim it after
    // a crash/shutdown without consuming an enqueue attempt.
    if (await cancelled()) throw new JobError("cancelled", "schedule_tick cancelled");

    let built: ReturnType<typeof buildScheduledRun>;
    try {
      built = buildScheduledRun(occurrence);
    } catch (error) {
      await deps.fail({ workspaceId: input.workspaceId, occurrenceId: occurrence.occurrenceId, error });
      result.failed += 1;
      input.log.error("scheduled occurrence has invalid payload", {
        occurrenceId: occurrence.occurrenceId,
        scheduleId: occurrence.scheduleId,
        error: reasonOf(error),
      });
      continue;
    }

    let runId: string;
    try {
      const enqueued = await deps.enqueue({ occurrence, run: built.run });
      runId = enqueued.runId;
      result.enqueued += 1;
    } catch (error) {
      if (permanentEnqueueError(error)) {
        await deps.fail({ workspaceId: input.workspaceId, occurrenceId: occurrence.occurrenceId, error });
        result.failed += 1;
        input.log.error("scheduled run permanently rejected", {
          occurrenceId: occurrence.occurrenceId,
          scheduleId: occurrence.scheduleId,
          error: reasonOf(error),
        });
      } else {
        const attempt = occurrence.failureCount + 1;
        if (attempt >= maxEnqueueAttempts) {
          await deps.fail({ workspaceId: input.workspaceId, occurrenceId: occurrence.occurrenceId, error });
          result.failed += 1;
          input.log.error("scheduled run enqueue attempts exhausted", {
            occurrenceId: occurrence.occurrenceId,
            scheduleId: occurrence.scheduleId,
            attempt,
            error: reasonOf(error),
          });
        } else {
          await deps.retry({
            workspaceId: input.workspaceId,
            occurrenceId: occurrence.occurrenceId,
            error,
            retryAt: retryAt(input.now, attempt, retryBaseMs),
          });
          input.log.warn("scheduled run enqueue will retry", {
            occurrenceId: occurrence.occurrenceId,
            scheduleId: occurrence.scheduleId,
            attempt,
            error: reasonOf(error),
          });
        }
      }
      continue;
    }

    try {
      const marked = await deps.markEnqueued({
        workspaceId: input.workspaceId,
        occurrenceId: occurrence.occurrenceId,
        runId,
      });
      if (!marked) {
        // A duplicate callback or a concurrent disable can legitimately lose
        // the mark race. The manifest lookup makes a later retry idempotent.
        input.log.warn("scheduled run mark was not applied", { occurrenceId: occurrence.occurrenceId, runId });
      } else {
        input.log.info("scheduled run enqueued", {
          occurrenceId: occurrence.occurrenceId,
          runId,
          templateId: built.plan.templateId,
        });
      }
    } catch (error) {
      // The run is already durable. Leave the occurrence claimed; its lease
      // recovery plus manifest lookup closes the crash-after-enqueue window.
      input.log.error("scheduled run mark failed; occurrence remains recoverable", {
        occurrenceId: occurrence.occurrenceId,
        runId,
        error: reasonOf(error),
      });
    }
  }
  return result;
}

export function createSchedulerHandler(deps: SchedulerHandlerDeps): JobHandler {
  return {
    id: "schedule_tick",
    kinds: ["schedule_tick"],
    async handle(ctx: JobContext): Promise<HandlerResult> {
      const parsed = tickPayloadSchema.safeParse(ctx.job.payload);
      if (!parsed.success) throw new JobError("validation", "schedule_tick: strict payload { workspaceId } required");
      const { workspaceId } = parsed.data;
      await assertTickContext(ctx, workspaceId);
      await processScheduleTick(deps, {
        workspaceId,
        now: (deps.now ?? (() => new Date()))(),
        attempt: ctx.job.attempts,
        signal: ctx.signal,
        isCancelled: () => ctx.queue.isCancelRequested(ctx.job.id),
        log: ctx.log,
      });
      return { completeness: 1 };
    },
  };
}
