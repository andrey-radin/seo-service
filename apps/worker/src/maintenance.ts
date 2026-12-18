import { asc } from "drizzle-orm";
import { workspaces, type DbHandle } from "@seo/db";
import type { Logger } from "./logger";
import {
  processScheduleTick,
  type SchedulerHandlerDeps,
} from "./handlers/scheduler";
import {
  processNotificationOutboxTick,
  type NotificationOutboxHandlerDeps,
} from "./handlers/notification-outbox";

export interface ServiceMaintenanceDeps {
  handle: Pick<DbHandle, "db" | "withSystem" | "withWorkspace">;
  scheduler: SchedulerHandlerDeps;
  outbox: NotificationOutboxHandlerDeps;
  log: Pick<Logger, "info" | "warn" | "error">;
  now?: () => Date;
  limit?: number;
}

export interface ServiceMaintenanceResult {
  workspaces: number;
  schedules: { claimed: number; enqueued: number; failed: number };
  notifications: { claimed: number; delivered: number; retried: number; dead: number };
  failures: number;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Cross-workspace recovery timer for the service lane. Identity lookup happens
 * in system scope; every schedule/outbox operation then runs in that tenant's
 * scope. Scheduled content runs are created only by the real enqueueRun adapter.
 */
export async function runServiceMaintenance(
  deps: ServiceMaintenanceDeps,
  input: { signal?: AbortSignal } = {},
): Promise<ServiceMaintenanceResult> {
  const signal = input.signal ?? new AbortController().signal;
  const result: ServiceMaintenanceResult = {
    workspaces: 0,
    schedules: { claimed: 0, enqueued: 0, failed: 0 },
    notifications: { claimed: 0, delivered: 0, retried: 0, dead: 0 },
    failures: 0,
  };
  const workspaceIds = await deps.handle.withSystem(async () =>
    deps.handle.db.select({ id: workspaces.id }).from(workspaces).orderBy(asc(workspaces.id)),
  );

  for (const { id: workspaceId } of workspaceIds) {
    if (signal.aborted) break;
    try {
      await deps.handle.withWorkspace(workspaceId, async () => {
        const now = (deps.now ?? (() => new Date()))();
        try {
          const schedule = await processScheduleTick(deps.scheduler, {
            workspaceId,
            now,
            attempt: 0,
            signal,
            isCancelled: () => signal.aborted,
            log: deps.log,
          });
          result.schedules.claimed += schedule.claimed;
          result.schedules.enqueued += schedule.enqueued;
          result.schedules.failed += schedule.failed;
        } catch (error) {
          if (signal.aborted) throw error;
          result.failures += 1;
          deps.log.error("service maintenance schedule tick failed", { workspaceId, error: reasonOf(error) });
        }
        if (signal.aborted) return;
        try {
          const outbox = await processNotificationOutboxTick(deps.outbox, {
            workspaceId,
            now: (deps.now ?? (() => new Date()))(),
            signal,
            isCancelled: () => signal.aborted,
            log: deps.log,
            ...(deps.limit !== undefined ? { limit: deps.limit } : {}),
          });
          result.notifications.claimed += outbox.claimed;
          result.notifications.delivered += outbox.delivered;
          result.notifications.retried += outbox.retried;
          result.notifications.dead += outbox.dead;
        } catch (error) {
          if (signal.aborted) throw error;
          result.failures += 1;
          deps.log.error("service maintenance outbox tick failed", { workspaceId, error: reasonOf(error) });
        }
      });
      result.workspaces += 1;
    } catch (error) {
      if (signal.aborted) break;
      result.failures += 1;
      deps.log.error("service maintenance workspace failed", { workspaceId, error: reasonOf(error) });
    }
  }
  return result;
}

/** Non-overlapping, abortable timer. The initial tick runs immediately. */
export function startServiceMaintenance(
  deps: ServiceMaintenanceDeps,
  options: { intervalMs?: number; signal?: AbortSignal } = {},
): () => Promise<void> {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const abort = (): void => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abort();
  else externalSignal?.addEventListener("abort", abort, { once: true });
  const intervalMs = Math.min(Math.max(options.intervalMs ?? 30_000, 1_000), 3_600_000);
  let stopped = false;
  let active: Promise<void> | null = null;

  const run = (): Promise<void> => {
    if (stopped) return active ?? Promise.resolve();
    if (active) return active;
    active = runServiceMaintenance(deps, { signal: controller.signal })
      .then((result) => {
        if (result.schedules.claimed || result.notifications.claimed || result.failures) {
          deps.log.info("service maintenance tick completed", { ...result });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          deps.log.error("service maintenance tick failed", { error: reasonOf(error) });
        }
      })
      .finally(() => { active = null; });
    return active;
  };

  const interval = setInterval(() => { void run(); }, intervalMs);
  interval.unref?.();
  void run();

  return async (): Promise<void> => {
    if (stopped) {
      await active;
      return;
    }
    stopped = true;
    externalSignal?.removeEventListener("abort", abort);
    controller.abort();
    clearInterval(interval);
    await active;
  };
}
