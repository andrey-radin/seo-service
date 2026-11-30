import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  JobError,
  parseEnv,
  type Lane,
  type JobKind,
  type FrozenPipelinePlan,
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
import { currentLlmContext } from "./llm-context";
import { createLogger } from "./logger";
import type { WorkerQueue } from "./ports";
import { Worker } from "./worker";
import { buildRegistry } from "./handlers/index";
import { buildPipelinePlan } from "@seo/tools";
import type { JobHandler } from "./handlers/types";

const RUN_ID = randomUUID();
const PROJECT_ID = randomUUID();
const USER_ID = randomUUID();
const WORKSPACE_ID = randomUUID();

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
  terminalResults: FinalizeUnitResult[] = [];
  heartbeats: string[] = [];
  heartbeatAttempts = new Map<string, number | undefined>();
  released: string[] = [];
  releaseAttempts = new Map<string, number | undefined>();
  dependents: Array<{ runId: string; failedJobId: string }> = [];
  deadNotifications: Array<{ jobId: string; runId: string; errorClass: string | null }> = [];
  runNotifications: string[] = [];
  workerHeartbeats: string[] = [];
  cancelRequested = new Set<string>();
  cancelChecks: string[] = [];
  enqueued: EnqueueUnitParams[] = [];
  planEnqueues: Array<{ runId: string; plan: FrozenPipelinePlan }> = [];
  enqueuePlanError: Error | null = null;
  nextFinalize: Partial<FinalizeUnitResult> | null = null;
  reclaimResult: ReclaimResult = { requeued: 0, deadJobIds: [], dead: [] };
  workspaceByRun = new Map<string, string>([[RUN_ID, WORKSPACE_ID]]);
  workspaceLookups: string[] = [];
  workspaceScopes: string[] = [];
  events: string[] = [];
  finalizeContexts: unknown[] = [];
  billingLookups: string[] = [];

  async getWorkspaceId(runId: string): Promise<string | null> {
    this.workspaceLookups.push(runId);
    return this.workspaceByRun.get(runId) ?? null;
  }

  async withWorkspace<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
    this.workspaceScopes.push(workspaceId);
    this.events.push(`scope:start:${workspaceId}`);
    try {
      return await operation();
    } finally {
      this.workspaceScopes.pop();
      this.events.push(`scope:end:${workspaceId}`);
    }
  }

  private currentScope(): string {
    return this.workspaceScopes.at(-1) ?? "none";
  }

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

  async heartbeat(jobId: string, _workerId: string, attempts?: number): Promise<void> {
    this.heartbeats.push(jobId);
    this.heartbeatAttempts.set(jobId, attempts);
  }

  async reclaim(): Promise<ReclaimResult> {
    const result = this.reclaimResult;
    this.reclaimResult = { requeued: 0, deadJobIds: [], dead: [] };
    return result;
  }

  async finalize(input: FinalizeUnitInput): Promise<FinalizeUnitResult> {
    this.events.push(`finalize:${this.currentScope()}:${input.jobId}`);
    this.finalized.push(input);
    this.finalizeContexts.push(currentLlmContext());
    const durableStatus = this.nextFinalize?.status
      ?? (this.cancelRequested.has(input.jobId) ? "cancelled" : input.status);
    const result: FinalizeUnitResult = {
      terminal: true,
      retried: false,
      status: durableStatus,
      completeness: durableStatus === "cancelled" ? 0 : 1,
      spend: 0,
      refund: 0,
      ...this.nextFinalize,
    };
    this.terminalResults.push(result);
    return result;
  }

  async release(jobId: string, _workerId: string, attempts?: number): Promise<void> {
    this.released.push(jobId);
    this.releaseAttempts.set(jobId, attempts);
  }

  async isCancelRequested(jobId: string): Promise<boolean> {
    this.cancelChecks.push(jobId);
    return this.cancelRequested.has(jobId);
  }

  async getRun(): Promise<RunJobContext | null> {
    return this.run;
  }

  async getBilling(runId: string): Promise<RunBillingContext | null> {
    this.billingLookups.push(runId);
    return this.billing;
  }

  async enqueueUnit(params: EnqueueUnitParams): Promise<string> {
    this.enqueued.push(params);
    return `job-${this.enqueued.length}`;
  }

  async enqueuePlan(input: { runId: string; plan: FrozenPipelinePlan }): Promise<Array<{ unitIndex: number; jobId: string }>> {
    this.planEnqueues.push(input);
    if (this.enqueuePlanError) throw this.enqueuePlanError;
    return input.plan.steps.map((step, index) => ({ unitIndex: step.unitIndex, jobId: `job-${index + 1}` }));
  }

  async failDependents(runId: string, failedJobId: string): Promise<string[]> {
    this.events.push(`dependents:${this.currentScope()}:${failedJobId}`);
    this.dependents.push({ runId, failedJobId });
    return [];
  }

  async notifyJobDead(input: {
    jobId: string;
    runId: string;
    errorClass: string | null;
  }): Promise<void> {
    this.events.push(`notify-dead:${this.currentScope()}:${input.jobId}`);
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
  sink?: (line: string) => void,
): Worker {
  return new Worker({
    queue,
    config: buildConfig(configOverrides),
    registry: buildRegistry([handler]),
    logger: createLogger({ name: "test", sink: sink ?? (() => undefined) }),
    sleep: (ms) => sleep(ms),
  });
}

async function withRunningWorker(worker: Worker, operation: () => Promise<void>): Promise<void> {
  const started = worker.start();
  try {
    await operation();
  } finally {
    try {
      await worker.stop("test");
    } finally {
      await started;
    }
  }
}

describe("worker loop", () => {
  it("isolates exact workspace and run LLM context across overlapping handlers", async () => {
    const queue = new FakeQueue();
    const firstRun = randomUUID();
    const secondRun = randomUUID();
    const firstWorkspace = randomUUID();
    const secondWorkspace = randomUUID();
    const firstJob = makeJob({ runId: firstRun });
    const secondJob = makeJob({ runId: secondRun });
    queue.claims.push(firstJob, secondJob);
    queue.workspaceByRun.set(firstRun, firstWorkspace);
    queue.workspaceByRun.set(secondRun, secondWorkspace);

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const observed = new Map<string, unknown[]>();
    const worker = makeWorker(queue, makeHandler(async (ctx) => {
      const values = [currentLlmContext()];
      observed.set(ctx.job.runId, values);
      await (ctx.job.runId === firstRun ? firstGate : secondGate);
      values.push(currentLlmContext());
      return { completeness: 1 };
    }), { limits: { ...buildConfig().limits, default: 2 } });

    expect(currentLlmContext()).toBeNull();
    const started = worker.start();
    try {
      await waitFor(() => observed.size === 2);
      expect(queue.workspaceLookups).toEqual(expect.arrayContaining([firstRun, secondRun]));
      releaseFirst();
      releaseSecond();
      await waitFor(() => queue.finalized.length === 2 && worker.inFlight === 0);

      expect(observed.get(firstRun)).toEqual([
        { workspaceId: firstWorkspace, runId: firstRun },
        { workspaceId: firstWorkspace, runId: firstRun },
      ]);
      expect(observed.get(secondRun)).toEqual([
        { workspaceId: secondWorkspace, runId: secondRun },
        { workspaceId: secondWorkspace, runId: secondRun },
      ]);
      expect(queue.finalizeContexts).toEqual([null, null]);
      expect(currentLlmContext()).toBeNull();
    } finally {
      releaseFirst();
      releaseSecond();
      try {
        await worker.stop("test");
      } finally {
        await started;
      }
    }
  });

  it("claims a job, runs the handler and finalizes done", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({
      jobId: job.id,
      workerId: "worker-test-1",
      attempts: job.attempts,
      status: "done",
      completeness: 1,
    });
    expect(queue.runNotifications).toContain(RUN_ID);
    expect(queue.dependents).toHaveLength(0);
  });

  it("heartbeats the exact claimed attempt token", async () => {
    const queue = new FakeQueue();
    const job = makeJob({ attempts: 2 });
    queue.claims.push(job);
    const worker = makeWorker(queue, makeHandler(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      return { completeness: 1 };
    }));

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.heartbeatAttempts.has(job.id));
    });

    expect(queue.heartbeatAttempts.get(job.id)).toBe(2);
  });

  it("retries retryable errors without failing dependents", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    queue.nextFinalize = { terminal: false, retried: true, status: "failed" };
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new JobError("provider_error", "upstream 502");
    }));

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({
      attempts: job.attempts,
      status: "failed",
      errorClass: "provider_error",
      lastErrorDetail: "upstream 502",
    });
    expect(queue.dependents).toHaveLength(0);
    expect(queue.deadNotifications).toHaveLength(0);
  });

  it("ignores stale failure finalization without reporting a retry", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    const logs: string[] = [];
    queue.claims.push(job);
    queue.nextFinalize = { terminal: false, retried: false, status: "failed" };
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new JobError("provider_error", "upstream 502");
    }), {}, (line) => logs.push(line));

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    const messages = logs.map((line) => (JSON.parse(line) as { msg: string }).msg);
    expect(messages).toContain("job finalization ignored: stale lease");
    expect(messages).not.toContain("job scheduled for retry");
    expect(queue.dependents).toHaveLength(0);
    expect(queue.deadNotifications).toHaveLength(0);
    expect(queue.events).toEqual([
      `scope:start:${WORKSPACE_ID}`,
      `scope:end:${WORKSPACE_ID}`,
      `scope:start:${WORKSPACE_ID}`,
      `finalize:${WORKSPACE_ID}:${job.id}`,
      `scope:end:${WORKSPACE_ID}`,
      `scope:start:${WORKSPACE_ID}`,
      `scope:end:${WORKSPACE_ID}`,
    ]);
  });

  it("notifies DLQ on terminal dead without a second dependent cascade", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    queue.nextFinalize = { status: "dead" };
    const worker = makeWorker(queue, makeHandler(async () => {
      throw new JobError("timeout");
    }));

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.dependents).toEqual([]);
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

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({
      attempts: job.attempts,
      status: "cancelled",
      errorClass: "cancelled",
    });
  });

  it("aborts an active handler when heartbeat observes durable cancellation", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    let markAborted!: () => void;
    const aborted = new Promise<void>((resolve) => { markAborted = resolve; });
    let markHandlerStarted!: () => void;
    const handlerStarted = new Promise<void>((resolve) => { markHandlerStarted = resolve; });
    const worker = makeWorker(queue, makeHandler((ctx) => new Promise((_resolve, reject) => {
      markHandlerStarted();
      if (ctx.signal.aborted) {
        markAborted();
        reject(new JobError("cancelled", "aborted"));
        return;
      }
      ctx.signal.addEventListener("abort", () => {
        markAborted();
        reject(new JobError("cancelled", "aborted"));
      });
    })));

    const started = worker.start();
    try {
      await handlerStarted;
      queue.cancelRequested.add(job.id);
      await waitFor(() => queue.finalized.length === 1);
      await aborted;

      expect(queue.cancelChecks.length).toBeGreaterThan(1);
      expect(queue.finalized[0]).toMatchObject({
        jobId: job.id,
        status: "cancelled",
        errorClass: "cancelled",
      });
      expect(queue.dependents).toEqual([]);
      expect(queue.deadNotifications).toEqual([]);
    } finally {
      try {
        await worker.stop("test");
      } finally {
        await started;
      }
    }
  });

  it("finalizes cancelled when cancellation arrives while the handler is finishing", async () => {
    const queue = new FakeQueue();
    const job = makeJob();
    queue.claims.push(job);
    const worker = makeWorker(queue, makeHandler(async () => {
      queue.cancelRequested.add(job.id);
      return { completeness: 1 };
    }));

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.terminalResults[0]).toMatchObject({
      terminal: true,
      status: "cancelled",
      completeness: 0,
      spend: 0,
    });
    expect(queue.dependents).toEqual([]);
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
    try {
      await waitFor(() => worker.inFlight === 1);
      await sleep(10);
      await worker.stop("SIGTERM");
      await started;

      expect(queue.released).toContain(job.id);
      expect(queue.releaseAttempts.get(job.id)).toBe(job.attempts);
      expect(queue.finalized).toHaveLength(0);
    } finally {
      try {
        await worker.stop("test");
      } finally {
        await started;
      }
    }
  });

  it("settles reclaimed dead jobs before notifying DLQ without a second cascade", async () => {
    const queue = new FakeQueue();
    const deadJobId = randomUUID();
    queue.reclaimResult = {
      requeued: 0,
      deadJobIds: [deadJobId],
      dead: [{ jobId: deadJobId, runId: RUN_ID }],
    };
    queue.nextFinalize = { status: "dead" };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.deadNotifications.length === 1);
    });

    expect(queue.finalized).toEqual([{
      jobId: deadJobId,
      status: "failed",
      errorClass: "timeout",
    }]);
    expect(queue.dependents).toEqual([]);
    expect(queue.deadNotifications[0]).toMatchObject({ jobId: deadJobId, errorClass: "timeout" });
    expect(queue.workspaceLookups).toEqual([RUN_ID]);
    expect(queue.events).toEqual([
      `scope:start:${WORKSPACE_ID}`,
      `finalize:${WORKSPACE_ID}:${deadJobId}`,
      `notify-dead:${WORKSPACE_ID}:${deadJobId}`,
      `scope:end:${WORKSPACE_ID}`,
    ]);
  });

  it("does not cascade or notify DLQ when reclaimed finalization becomes cancelled", async () => {
    const queue = new FakeQueue();
    const deadJobId = randomUUID();
    queue.reclaimResult = {
      requeued: 0,
      deadJobIds: [deadJobId],
      dead: [{ jobId: deadJobId, runId: RUN_ID }],
    };
    queue.nextFinalize = {
      terminal: true,
      retried: false,
      status: "cancelled",
      completeness: 0,
      spend: 0,
      refund: 1,
    };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.events.includes(`scope:end:${WORKSPACE_ID}`));
    });

    expect(queue.terminalResults[0]).toMatchObject({ terminal: true, status: "cancelled" });
    expect(queue.dependents).toEqual([]);
    expect(queue.deadNotifications).toEqual([]);
    expect(queue.events).toEqual([
      `scope:start:${WORKSPACE_ID}`,
      `finalize:${WORKSPACE_ID}:${deadJobId}`,
      `scope:end:${WORKSPACE_ID}`,
    ]);
  });

  it("does not cascade or notify DLQ when reclaimed finalization loses a lease race", async () => {
    const queue = new FakeQueue();
    const deadJobId = randomUUID();
    queue.reclaimResult = {
      requeued: 0,
      deadJobIds: [deadJobId],
      dead: [{ jobId: deadJobId, runId: RUN_ID }],
    };
    queue.nextFinalize = { terminal: false, retried: false, status: "failed" };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.events.includes(`scope:end:${WORKSPACE_ID}`));
    });

    expect(queue.finalized).toEqual([{
      jobId: deadJobId,
      status: "failed",
      errorClass: "timeout",
    }]);
    expect(queue.workspaceLookups).toEqual([RUN_ID]);
    expect(queue.dependents).toEqual([]);
    expect(queue.deadNotifications).toEqual([]);
    expect(queue.events).toEqual([
      `scope:start:${WORKSPACE_ID}`,
      `finalize:${WORKSPACE_ID}:${deadJobId}`,
      `scope:end:${WORKSPACE_ID}`,
    ]);
  });
});

describe("pipeline orchestrator handler", () => {
  it("enqueues planned jobs atomically without caller billing, lane, or settlement overrides", async () => {
    const queue = new FakeQueue();
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: {
        templateId: "quick_audit",
        input: { projectId: PROJECT_ID, url: "https://example.ru/", limit: 300, region: "213" },
      },
      costEstimate: 20,
    });
    const plan = buildPipelinePlan("quick_audit", job.payload.input, {
      projectId: PROJECT_ID,
      region: "213",
    });
    queue.claims.push(job);
    queue.run.manifest = {
      ...queue.run.manifest,
      pipelinePlan: plan,
    };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.planEnqueues).toEqual([{ runId: job.runId, plan }]);
    expect(queue.enqueued).toHaveLength(0);
    expect(queue.billingLookups).toHaveLength(0);
    expect(queue.finalized[0]).toMatchObject({
      attempts: job.attempts,
      status: "done",
    });
    expect(queue.finalized[0]).not.toHaveProperty("deferSettlement");
  });

  it("uses one all-or-nothing plan enqueue and exposes no partially enqueued steps", async () => {
    const queue = new FakeQueue();
    queue.enqueuePlanError = new Error("plan insert failed");
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: { templateId: "quick_audit", input: {} },
    });
    queue.claims.push(job);
    const plan = buildPipelinePlan("quick_audit", {
      projectId: PROJECT_ID,
      url: "https://example.ru/",
      limit: 300,
      region: "213",
    }, { projectId: PROJECT_ID, region: "213" });
    queue.run.manifest = { ...queue.run.manifest, pipelinePlan: plan };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.planEnqueues).toEqual([{ runId: job.runId, plan }]);
    expect(queue.enqueued).toHaveLength(0);
    expect(queue.finalized[0]).toMatchObject({ status: "failed", errorClass: "unknown" });
  });

  it("fails with validation when the frozen plan template does not match", async () => {
    const queue = new FakeQueue();
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: { templateId: "full_diagnostics", input: {} },
    });
    queue.claims.push(job);
    queue.run.manifest = {
      ...queue.run.manifest,
      pipelinePlan: buildPipelinePlan("quick_audit", {
        projectId: PROJECT_ID,
        url: "https://example.ru/",
        limit: 300,
        region: "213",
      }, { projectId: PROJECT_ID, region: "213" }),
    };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({
      status: "failed",
      errorClass: "validation",
    });
    expect(queue.enqueued).toHaveLength(0);
  });

  it("fails with validation when the frozen plan has no project but the run is project-scoped", async () => {
    const queue = new FakeQueue();
    const job = makeJob({
      kind: "pipeline_orchestrator",
      payload: {
        templateId: "quick_audit",
        input: { projectId: PROJECT_ID, url: "https://example.ru/", limit: 300, region: "213" },
      },
    });
    queue.claims.push(job);
    queue.run.manifest = {
      ...queue.run.manifest,
      pipelinePlan: buildPipelinePlan("quick_audit", job.payload.input, {
        projectId: null,
        region: "213",
      }),
    };
    const worker = makeWorker(queue);

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({
      attempts: job.attempts,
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

    await withRunningWorker(worker, async () => {
      await waitFor(() => queue.finalized.length === 1);
    });

    expect(queue.finalized[0]).toMatchObject({ status: "cancelled", errorClass: "cancelled" });
    expect(queue.enqueued).toHaveLength(0);
  });
});
