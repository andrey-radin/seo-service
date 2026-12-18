import {
  JobError,
  errorClassDefinition,
  type ErrorClassCode,
} from "@seo/shared";
import {
  ContentConflictError,
  ContentValidationError,
  EnqueueValidationError,
  type ClaimedJob,
} from "@seo/db";
import {
  limitFor,
  resolveGroup,
  type WorkerConfig,
} from "./config";
import type { HandlerRegistry } from "./handlers/types";
import { createLogger, type Logger } from "./logger";
import { runWithLlmContext } from "./llm-context";
import type { WorkerQueue } from "./ports";

/**
 * Цикл worker-а (§6): claim по lane → групповые лимиты → handler → финализация
 * с корректным списанием. Heartbeat каждые N секунд, reclaim зависших локов,
 * graceful shutdown с возвратом незавершённых джоб в очередь.
 */

interface ActiveJob {
  job: ClaimedJob;
  controller: AbortController;
  group: string;
  acquired: boolean;
  promise: Promise<void>;
}

export interface WorkerDeps {
  queue: WorkerQueue;
  config: WorkerConfig;
  registry: HandlerRegistry;
  logger?: Logger;
  /** Инъекция для тестов: не держит процесс. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

export class Worker {
  private readonly queue: WorkerQueue;
  private readonly config: WorkerConfig;
  private readonly registry: HandlerRegistry;
  private readonly logger: Logger;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly active = new Map<string, ActiveJob>();
  private readonly busyByGroup = new Map<string, number>();
  private waiters: Array<() => void> = [];
  private timers: NodeJS.Timeout[] = [];
  private loopPromise: Promise<void> | null = null;
  private stopping = false;
  private stopPromise: Promise<void> | null = null;

  constructor(deps: WorkerDeps) {
    this.queue = deps.queue;
    this.config = deps.config;
    this.registry = deps.registry;
    this.logger = deps.logger ?? createLogger({ name: "worker" });
    this.sleep = deps.sleep ?? defaultSleep;
  }

  get inFlight(): number {
    return this.active.size;
  }

  get isStopping(): boolean {
    return this.stopping;
  }

  /** Блокирующий запуск: возвращает управление после stop(). */
  async start(): Promise<void> {
    if (this.loopPromise) throw new Error("Worker already started");
    this.logger.info("worker starting", {
      workerId: this.config.workerId,
      lane: this.config.lane,
      implementedKinds: this.registry.implementedKinds,
      maxClaim: this.config.maxClaim,
    });

    await this.reclaimOnce();
    await this.safeHeartbeatWorker();

    this.timers.push(setInterval(() => void this.heartbeatOnce(), this.config.heartbeatMs));
    this.timers.push(setInterval(() => void this.reclaimOnce(), this.config.reclaimMs));
    for (const timer of this.timers) timer.unref?.();

    this.loopPromise = this.loop();
    await this.loopPromise;
  }

  async stop(reason = "shutdown"): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.logger.info("worker stopping", { reason, inFlight: this.active.size });

    this.stopPromise = (async () => {
      for (const timer of this.timers) clearInterval(timer);
      this.timers = [];
      this.wakeWaiters();

      await this.raceIdle(this.config.shutdownGraceMs);

      for (const entry of this.active.values()) entry.controller.abort();
      await this.raceIdle(5_000);

      // Не дождались — возвращаем локи в очередь; stale-reclaim подстрахует.
      for (const entry of this.active.values()) {
        try {
          await this.queue.release(entry.job.id, this.config.workerId, entry.job.attempts);
          this.logger.warn("job lock released on shutdown", {
            jobId: entry.job.id,
            runId: entry.job.runId,
            kind: entry.job.kind,
          });
        } catch (error) {
          this.logger.error("failed to release job lock", {
            jobId: entry.job.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      this.logger.info("worker stopped", { reason });
    })();

    return this.stopPromise;
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      try {
        const free = this.config.maxClaim - this.active.size;
        if (free <= 0) {
          await this.sleep(this.config.pollMs);
          continue;
        }

        const jobs = await this.queue.claimJobs({
          lane: this.config.lane,
          workerId: this.config.workerId,
          limit: free,
        });

        if (jobs.length === 0) {
          await this.sleep(this.config.pollMs);
          continue;
        }

        for (const job of jobs) this.dispatch(job);
      } catch (error) {
        this.logger.error("claim loop error", {
          error: error instanceof Error ? error.message : String(error),
        });
        await this.sleep(Math.min(this.config.pollMs * 5, 10_000));
      }
    }
  }

  private dispatch(job: ClaimedJob): void {
    const group = resolveGroup(job.kind, job.payload, job.lane);
    const entry: ActiveJob = {
      job,
      controller: new AbortController(),
      group,
      acquired: false,
      promise: Promise.resolve(),
    };
    this.active.set(job.id, entry);

    entry.promise = this.runEntry(entry)
      .catch((error: unknown) => {
        this.logger.error("unhandled job error", {
          jobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (entry.acquired) this.releaseGroup(entry.group);
        this.active.delete(job.id);
      });
  }

  private async runEntry(entry: ActiveJob): Promise<void> {
    const { job } = entry;
    entry.acquired = await this.acquireGroup(entry.group);

    if (!entry.acquired || this.stopping || entry.controller.signal.aborted) {
      await this.queue.release(job.id, this.config.workerId, job.attempts);
      return;
    }

    await this.execute(entry);
  }

  private async execute(entry: ActiveJob): Promise<void> {
    const { job } = entry;
    const log = this.logger.child({
      jobId: job.id,
      runId: job.runId,
      kind: job.kind,
      lane: job.lane,
      attempt: job.attempts,
    });
    const startedAt = Date.now();
    const handler = this.registry.resolve(job.kind);
    log.info("job start", { handler: handler.id, unitIndex: job.unitIndex });

    let workspaceId: string | null = null;
    try {
      workspaceId = await this.queue.getWorkspaceId(job.runId);
      if (!workspaceId) {
        // Never execute an orphan/foreign run with a guessed or shared tenant.
        await this.queue.release(job.id, this.config.workerId, job.attempts);
        log.error("job workspace not found; lock released");
        return;
      }

      if (await this.queue.isCancelRequested(job.id)) {
        throw new JobError("cancelled", "cancel_requested before start");
      }

      const scopedWorkspaceId = workspaceId;
      await this.queue.withWorkspace(scopedWorkspaceId, async () => {
        const result = await runWithLlmContext(
          { workspaceId: scopedWorkspaceId, runId: job.runId },
          () => handler.handle({
            job,
            signal: entry.controller.signal,
            log,
            queue: this.queue,
            env: this.config.env,
          }),
        );

        const finalized = await this.queue.finalize({
          jobId: job.id,
          workerId: this.config.workerId,
          attempts: job.attempts,
          status: "done",
          completeness: result?.completeness ?? 1,
          browserSeconds: result?.browserSeconds ?? null,
          captchaTimeoutSeconds: result?.captchaTimeoutSeconds ?? null,
        });

        if (!finalized.terminal) {
          log.info("job finalization ignored: stale lease");
        } else {
          log.info("job done", {
            ms: Date.now() - startedAt,
            spend: finalized.spend,
            refund: finalized.refund,
          });
        }
      });
    } catch (error) {
      if (this.stopping && entry.controller.signal.aborted) {
        // Broker release must stay outside the tenant scope.
        await this.queue.release(job.id, this.config.workerId, job.attempts);
        log.warn("job interrupted by shutdown, lock released");
        return;
      }
      if (!workspaceId) throw error;
      await this.queue.withWorkspace(workspaceId, () => this.handleFailure(entry, error, startedAt));
    } finally {
      if (workspaceId) {
        await this.queue.withWorkspace(workspaceId, () => this.safeNotifyRunTerminal(job.runId));
      }
    }
  }

  private async handleFailure(entry: ActiveJob, error: unknown, startedAt: number): Promise<void> {
    const { job } = entry;
    const log = this.logger.child({ jobId: job.id, runId: job.runId, kind: job.kind });

    const jobError = error instanceof JobError ? error : null;
    const code: ErrorClassCode = entry.controller.signal.aborted && !this.stopping
      ? "cancelled"
      : jobError?.code
        ?? (error instanceof EnqueueValidationError
          || error instanceof ContentConflictError
          || error instanceof ContentValidationError
          ? "validation"
          : "unknown");
    const detail = jobError?.detail ?? (error instanceof Error ? error.message : String(error));

    if (this.stopping && entry.controller.signal.aborted) {
      try {
        await this.queue.release(job.id, this.config.workerId, job.attempts);
        log.warn("job interrupted by shutdown, lock released", { code });
      } catch (releaseError) {
        log.error("failed to release interrupted job", {
          error: releaseError instanceof Error ? releaseError.message : String(releaseError),
        });
      }
      return;
    }

    log.warn("job failed", {
      code,
      ms: Date.now() - startedAt,
      retryable: errorClassDefinition(code).retryable,
    });

    const finalized = await this.queue.finalize({
      jobId: job.id,
      workerId: this.config.workerId,
      attempts: job.attempts,
      status: code === "cancelled" ? "cancelled" : "failed",
      errorClass: code,
      lastErrorDetail: detail.slice(0, 4_000),
    });

    if (!finalized.terminal) {
      log.info(finalized.retried
        ? "job scheduled for retry"
        : "job finalization ignored: stale lease");
      return;
    }

    if (finalized.status === "dead") {
      await this.queue.notifyJobDead({ jobId: job.id, runId: job.runId, errorClass: code });
    }
  }

  private async heartbeatOnce(): Promise<void> {
    if (this.stopping) return;
    await this.safeHeartbeatWorker();
    const entries = [...this.active.values()];
    for (const entry of entries) {
      try {
        await this.queue.heartbeat(entry.job.id, this.config.workerId, entry.job.attempts);
        if (await this.queue.isCancelRequested(entry.job.id)) entry.controller.abort();
      } catch (error) {
        this.logger.warn("heartbeat failed", {
          jobId: entry.job.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async reclaimOnce(): Promise<void> {
    if (this.stopping) return;
    try {
      const result = await this.queue.reclaim(
        this.config.env.JOB_STALE_LOCK_MINUTES,
        this.config.lane,
      );
      if (result.requeued > 0) {
        this.logger.warn("stale jobs requeued", { count: result.requeued });
      }
      for (const dead of result.dead) {
        this.logger.error("job moved to DLQ", dead);
        const workspaceId = await this.queue.getWorkspaceId(dead.runId);
        if (!workspaceId) continue;
        await this.queue.withWorkspace(workspaceId, async () => {
          // Reclaim only mutates broker state. Finish the durable credit
          // settlement in the owning tenant before cascading or notifying.
          const finalized = await this.queue.finalize({
            jobId: dead.jobId,
            status: "failed",
            errorClass: "timeout",
          });
          if (!finalized.terminal || finalized.status !== "dead") {
            this.logger.info("reclaimed job not moved to DLQ", {
              jobId: dead.jobId,
              runId: dead.runId,
            });
            return;
          }
          await this.queue.notifyJobDead({
            jobId: dead.jobId,
            runId: dead.runId,
            errorClass: "timeout",
          });
        });
      }
    } catch (error) {
      this.logger.error("reclaim failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async safeHeartbeatWorker(): Promise<void> {
    try {
      await this.queue.heartbeatWorker({
        workerId: this.config.workerId,
        lane: this.config.lane,
        version: this.config.version,
      });
    } catch (error) {
      this.logger.warn("worker heartbeat failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async safeNotifyRunTerminal(runId: string): Promise<void> {
    try {
      await this.queue.notifyRunTerminal(runId);
    } catch (error) {
      this.logger.warn("run notification failed", {
        runId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private busyCount(group: string): number {
    return this.busyByGroup.get(group) ?? 0;
  }

  private async acquireGroup(group: string): Promise<boolean> {
    const limit = limitFor(this.config, group);
    while (this.busyCount(group) >= limit) {
      if (this.stopping) return false;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.busyByGroup.set(group, this.busyCount(group) + 1);
    return true;
  }

  private releaseGroup(group: string): void {
    this.busyByGroup.set(group, Math.max(0, this.busyCount(group) - 1));
    this.wakeWaiters();
  }

  private wakeWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  private async raceIdle(timeoutMs: number): Promise<void> {
    if (this.active.size === 0) return;
    const pending = [...this.active.values()].map((entry) => entry.promise);
    await Promise.race([Promise.allSettled(pending), this.sleep(timeoutMs)]);
  }
}

/** Групповой лимит для kind — нужен и тестам, и диагностике. */
export function groupForJob(job: ClaimedJob): string {
  return resolveGroup(job.kind, job.payload, job.lane);
}
