import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  JobError,
  parseEnv,
  type Lane,
  type JobKind,
} from "@seo/shared";
import type {
  ClaimedJob,
  EnqueueUnitParams,
  FinalizeUnitInput,
  FinalizeUnitResult,
  ReclaimResult,
  RunBillingContext,
  RunJobContext,
} from "@seo/db";
import { loadConfig, type WorkerConfig } from "./config";
import { createLogger } from "./logger";
import type { WorkerQueue } from "./ports";
import { Worker } from "./worker";
import { buildRegistry } from "./handlers/index";
import type { JobHandler } from "./handlers/types";

const RUN_ID = randomUUID();
const PROJECT_ID = randomUUID();
const USER_ID = randomUUID();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timeout");
    await sleep(2);
  }
}

function buildConfig(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  const env = parseEnv({
    DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/seo",
    NODE_ENV: "test",
    WORKER_HEARTBEAT_MS: "50",
    WORKER_RECLAIM_MS: "50",
    WORKER_POLL_MS: "5",
    WORKER_MAX_CLAIM: "2",
    CONCURRENCY_CRAWL: "1",
    BROWSER_SESSIONS_MAX: "1",
  });
  return {
    ...loadConfig({
      DATABASE_URL: env.DATABASE_URL,
      NODE_ENV: "test",
      WORKER_HEARTBEAT_MS: "50",
      WORKER_RECLAIM_MS: "50",
      WORKER_POLL_MS: "5",
      WORKER_MAX_CLAIM: "2",
      CONCURRENCY_CRAWL: "1",
      BROWSER_SESSIONS_MAX: "1",
    }),
    lane: "service",
    workerId: "worker-test-1",
    shutdownGraceMs: 20,
    ...overrides,
  };
}

function makeJob(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: randomUUID(),
    runId: RUN_ID,
    kind: "checks" as JobKind,
    payload: {},
    lane: "service" as Lane,
    method: null,
    unitIndex: 0,
    attempts: 1,
    maxAttempts: 3,
    costEstimate: 1,
    ...overrides,
  };
}

class FakeQueue implements WorkerQueue {
  claims: ClaimedJob[] = [];
  finalized: FinalizeUnitInput[] = [];
  heartbeats: string[] = [];
  released: string[] = [];
  dependents: Array<{ runId: string; failedJobId: string }> = [];
  deadNotifications: Array<{ jobId: string; runId: string; errorClass: string | null }> = [];
  runNotifications: string[] = [];
  workerHeartbeats: string[] = [];
  cancelRequested = new Set<string>();
  enqueued: EnqueueUnitParams[] = [];
  nextFinalize: Partial<FinalizeUnitResult> | null = null;
  reclaimResult: ReclaimResult = { requeued: 0, deadJobIds: [], dead: [] };

  run: RunJobContext = {
    runId: RUN_ID,
    projectId: PROJECT_ID,
    kind: "tool",
    toolId: "quick_audit",
    status: "running",
    manifest: { serpMethod: "cloud", region: "213" },
    initiatedBy: USER_ID,
    creditDate: "2026-11-18",
  };

  billing: RunBillingContext = {
    runId: RUN_ID,
    initiatedBy: USER_ID,
    creditDate: "2026-11-18",
    dailyLimit: 100,
    status: "running",
  };

  async claimJobs(input: { lane: Lane; workerId: string; limit: number }): Promise<ClaimedJob[]> {
    return this.claims.splice(0, input.limit).filter((job) => job.lane === input.lane);
  }

  async heartbeat(jobId: string): Promise<void> {
    this.heartbeats.push(jobId);
  }

  async reclaim(): Promise<ReclaimResult> {
    return this.reclaimResult;
  }

  async finalize(input: FinalizeUnitInput): Promise<FinalizeUnitResult> {
    this.finalized.push(input);
    return {
      terminal: true,
      retried: false,
      status: input.status,
      completeness: 1,
      spend: 0,
      refund: 0,
      ...this.nextFinalize,
    };
  }

  async release(jobId: string): Promise<void> {
    this.released.push(jobId);
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    return this.cancelRequested.has(jobId);
  }

  async getRun(): Promise<RunJobContext | null> {
    return this.run;
  }

  async getBilling(): Promise<RunBillingContext | null> {
    return this.billing;
  }

  async enqueueUnit(params: EnqueueUnitParams): Promise<string> {
    this.enqueued.push(params);
    return `job-${this.enqueued.length}`;
  }

  async failDependents(runId: string, failedJobId: string): Promise<string[]> {
    this.dependents.push({ runId, failedJobId });
    return [];
  }

  async notifyJobDead(input: {
    jobId: string;
    runId: string;
    errorClass: string | null;
  }): Promise<void> {
    this.deadNotifications.push(input);
  }

  async notifyRunTerminal(runId: string): Promise<void> {
    this.runNotifications.push(runId);
  }

  async heartbeatWorker(input: { workerId: string }): Promise<void> {
    this.workerHeartbeats.push(input.workerId);
  }
}

function makeHandler(
  handle: JobHandler["handle"],
  kinds: JobKind[] = ["checks"],
): JobHandler {
  return { id: "test", kinds, handle };
}

function makeWorker(
  queue: FakeQueue,
  handler: JobHandler = makeHandler(async () => ({ completeness: 1 })),
  configOverrides: Partial<WorkerConfig> = {},
): Worker {
  return new Worker({
    queue,
    config: buildConfig(configOverrides),
    registry: buildRegistry([handler]),
    logger: createLogger({ name: "test", sink: () => undefined }),
    sleep: (ms) => sleep(ms),
  });
}

describe("worker loop", () => {
  it("claims a job, runs the handler and finalizes done", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    const worker = makeWorker(queue);

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.finalized[0]).toMatchObject({
      jobId: job.id,
      workerId: "worker-test-1",
      status: "done",
      completeness: 1,
    });
    expect(queue.runNotifications).toContain(RUN_ID);
    expect(queue.dependents).toHaveLength(0);
  });

  it("retries retryable errors without failing dependents", async () => {
    const queue = new FakeQueue();
    queue.claims.push(makeJob());
    queue.nextFinalize = { terminal: false, retried: true, status: "failed" };
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new JobError("provider_error", "upstream 502");
    }));

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.finalized[0]).toMatchObject({
      status: "failed",
      errorClass: "provider_error",
      lastErrorDetail: "upstream 502",
    });
    expect(queue.dependents).toHaveLength(0);
    expect(queue.deadNotifications).toHaveLength(0);
  });

  it("fails dependents and notifies DLQ on terminal dead", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    queue.nextFinalize = { status: "dead" };
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new JobError("timeout");
    }));

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.dependents).toEqual([{ runId: job.runId, failedJobId: job.id }]);
    expect(queue.deadNotifications).toHaveLength(1);
    expect(queue.deadNotifications[0]!.errorClass).toBe("timeout");
  });

  it("finalizes cancelled when cancel_requested is set", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.cancelRequested.add(job.id);
    queue.claims.push(job);
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new Error("must not run");
    }));

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.finalized[0]).toMatchObject({
      status: "cancelled",
      errorClass: "cancelled",
    });
  });

  it("releases the lock of a job interrupted by graceful shutdown", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    const worker = makeWorker(
      queue,
      makeHandler(
        (ctx) =>
          new Promise((_resolve, reject) => {
            ctx.signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );

    const started = worker.start();
    await waitFor(() => queue.heartbeats.length >= 0 && worker.inFlight === 1);
    await sleep(10);
    await worker.stop("SIGTERM");
    await started;

    expect(queue.released).toContain(job.id);
    expect(queue.finalized).toHaveLength(0);
  });

  it("notifies DLQ for jobs reclaimed as dead", async () => {
    const queue = new FakeQueue();
    const deadJobId = randomUUID();
    queue.reclaimResult = {
      requeued: 0,
      deadJobIds: [deadJobId],
      dead: [{ jobId: deadJobId, runId: RUN_ID }],
    };
    const worker = makeWorker(queue);

    const started = worker.start();
    await waitFor(() => queue.deadNotifications.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.dependents).toEqual([{ runId: RUN_ID, failedJobId: deadJobId }]);
    expect(queue.deadNotifications[0]).toMatchObject({ jobId: deadJobId, errorClass: "timeout" });
  });
});

describe("pipeline orchestrator handler", () => {
  it("enqueues one job per step without double-reserving and defers settlement", async () => {
    const queue = new FakeQueue();
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: {
        templateId: "quick_audit",
        input: { projectId: PROJECT_ID, url: "https://example.ru/", limit: 300, region: "213" },
      },
      costEstimate: 20,
    });
    queue.claims.push(job);
    const worker = makeWorker(queue);

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.enqueued).toHaveLength(3);
    expect(queue.enqueued.map((unit) => unit.kind)).toEqual(["crawl", "tool_run", "report_render"]);
    expect(queue.enqueued.every((unit) => unit.reserveCredits === false)).toBe(true);
    expect(queue.enqueued[0]!.unitIndex).toBe(0);
    expect(queue.enqueued[1]!.dependsOn).toEqual(["job-1"]);
    expect(queue.enqueued[2]!.dependsOn).toEqual(["job-1", "job-2"]);
    expect(queue.enqueued[1]!.costEstimate).toBe(0);
    expect(queue.finalized[0]).toMatchObject({
      status: "done",
      deferSettlement: true,
    });
  });

  it("fails with validation for unknown template", async () => {
    const queue = new FakeQueue();
    queue.claims.push(
      makeJob({ kind: "pipeline_orchestrator", payload: { templateId: "nope", input: {} } }),
    );
    const worker = makeWorker(queue);

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.finalized[0]).toMatchObject({
      status: "failed",
      errorClass: "validation",
    });
    expect(queue.enqueued).toHaveLength(0);
  });

  it("fails with cancelled when cancel is requested between steps", async () => {
    const queue = new FakeQueue();
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: {
        templateId: "quick_audit",
        input: { projectId: PROJECT_ID, url: "https://example.ru/", limit: 300 },
      },
    });
    queue.claims.push(job);
    queue.cancelRequested.add(job.id);
    const worker = makeWorker(queue);

    const started = worker.start();
    await waitFor(() => queue.finalized.length === 1);
    await worker.stop("test");
    await started;

    expect(queue.finalized[0]).toMatchObject({ status: "cancelled", errorClass: "cancelled" });
    expect(queue.enqueued).toHaveLength(0);
  });
});
