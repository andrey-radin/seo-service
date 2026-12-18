import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FrozenPipelinePlan } from "@seo/shared";
import type * as ClientModule from "../client";
import type * as CreditsModule from "./credits";
import { jobs } from "../schema";
import {
  finalizeUnit,
  recomputeRunStatus,
  type FinalizeUnitInput,
  type FinalizeUnitResult,
} from "./runs";

type Database = ClientModule.Database;

const creditMocks = vi.hoisted(() => ({
  settleUnitCredits: vi.fn(),
  releaseRunReserve: vi.fn(),
}));

vi.mock("./credits", async (importOriginal) => ({
  ...await importOriginal<typeof CreditsModule>(),
  settleUnitCredits: creditMocks.settleUnitCredits,
  releaseRunReserve: creditMocks.releaseRunReserve,
}));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const WORKER_ID = "worker-current";
const OTHER_WORKER_ID = "worker-stale";
const CREDIT_DATE = "2026-11-27";
const CHILD_ONE_ID = "44444444-4444-4444-8444-444444444444";
const CHILD_TWO_ID = "55555555-5555-4555-8555-555555555555";

function pipelinePlan(costs: readonly number[] = [2, 1]): FrozenPipelinePlan {
  const units: FrozenPipelinePlan["units"] = costs.map((costEstimate, unitIndex) => ({
    kind: unitIndex === 0 ? "crawl" : "report_render",
    payload: unitIndex === 0 ? { url: "https://example.ru/" } : { format: "md" },
    laneContext: unitIndex === 0 ? { renderJs: true } : {},
    ...(unitIndex === 0 ? { method: "browser" as const } : {}),
    unitIndex,
    ...(unitIndex === 0 ? {} : { dependsOn: [0] }),
    idempotencyKey: `pipeline-unit-${unitIndex}-idempotency`,
    costEstimate,
    costUsdEstimate: 0,
  }));
  return {
    templateId: "quick_audit",
    specId: "F-T1-14",
    titleRu: "Быстрый аудит",
    input: {},
    context: { projectId: null },
    steps: units.map((unit, unitIndex) => ({
      stepId: `step-${unitIndex}`,
      order: unitIndex,
      kind: unit.kind,
      toolId: unit.kind,
      dependsOn: (unit.dependsOn ?? []).map((dependency) => `step-${dependency}`),
      unitIndex,
    })),
    units,
    creditsTotal: costs.reduce((sum, cost) => sum + cost, 0),
    costUsdTotal: 0,
  };
}

function pipelineChild(plan: FrozenPipelinePlan, unitIndex: number, overrides: Partial<Row> = {}): Row {
  const unit = plan.units[unitIndex]!;
  return {
    id: unitIndex === 0 ? CHILD_ONE_ID : CHILD_TWO_ID,
    unitIndex,
    kind: unit.kind,
    idempotencyKey: unit.idempotencyKey,
    status: "queued",
    costEstimate: unit.costEstimate,
    creditsSettled: false,
    lockedBy: null,
    errorClass: null,
    completeness: null,
    ...overrides,
  };
}

type Row = Record<string, unknown>;

interface FakeDatabase {
  update(table: unknown): FakeDatabase;
  set(values: Row): FakeDatabase;
  where(condition: SQL): FakeDatabase | Promise<Row[]>;
  execute(query: SQL): Promise<{ rows: Row[] }>;
  transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T>;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function finalizeInput(overrides: Partial<FinalizeUnitInput> = {}): FinalizeUnitInput {
  return {
    jobId: JOB_ID,
    workerId: WORKER_ID,
    attempts: 2,
    status: "done",
    completeness: 1,
    ...overrides,
  };
}

function fakeDatabase(options: {
  job?: Partial<Row>;
  run?: Partial<Row>;
  children?: Row[];
  runVisible?: boolean;
  onCount?: (count: number) => Promise<void>;
} = {}) {
  const run: Row = {
    id: RUN_ID,
    status: "running",
    cancelRequested: false,
    initiatedBy: USER_ID,
    createdAt: new Date("2026-11-26T21:00:00.000Z"),
    manifest: { creditDate: CREDIT_DATE },
    finishedAt: null,
    ...options.run,
  };
  const job: Row = {
    id: JOB_ID,
    runId: RUN_ID,
    status: "running",
    attempts: 2,
    maxAttempts: 3,
    costEstimate: 4,
    errorClass: null,
    lockedBy: WORKER_ID,
    lockedAt: new Date("2026-11-27T10:00:00.000Z"),
    heartbeatAt: new Date("2026-11-27T10:01:00.000Z"),
    kind: "checks",
    payload: {},
    creditsSettled: false,
    completeness: null,
    ...options.job,
  };
  const children = (options.children ?? []).map((child) => ({ ...child }));
  const events: string[] = [];
  const dialect = new PgDialect();
  let mode: "update" | null = null;
  let table = "";
  let condition: SQL | undefined;
  let updateValues: Row | undefined;
  let transactionDepth = 0;
  let maxTransactionDepth = 0;
  let ownerLockDepth = 0;
  let settlementDepth = 0;
  let updateDepth = 0;
  let countCalls = 0;
  let lockTail = Promise.resolve();
  let releaseRunLock: (() => void) | undefined;

  async function acquireRunLock(): Promise<() => void> {
    const previous = lockTail;
    let release!: () => void;
    lockTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    return release;
  }

  function finishUpdate(): Row[] {
    if (table !== getTableName(jobs) || !condition || !updateValues) {
      throw new Error("Unexpected Drizzle update in finalize fake");
    }
    const params = dialect.sqlToQuery(condition).params;
    if (params[0] !== JOB_ID) throw new Error("Unexpected job update target");
    events.push("update-job");
    updateDepth = transactionDepth;
    Object.assign(job, updateValues);
    return [{ ...job }];
  }

  async function execute(query: SQL): Promise<{ rows: Row[] }> {
    const text = dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
    const params = dialect.sqlToQuery(query).params;

    if (text.includes("JOIN jobs") && text.includes("FOR UPDATE OF r")) {
      events.push("lock-owner-run");
      ownerLockDepth = transactionDepth;
      const projected: Row = {
        id: run.id,
        initiatedBy: run.initiatedBy,
        creditDate: CREDIT_DATE,
        status: run.status,
        manifest: run.manifest,
        projectId: null,
      };
      if (text.includes('r.cancel_requested AS "cancelRequested"')) {
        projected.cancelRequested = run.cancelRequested;
      }
      return { rows: options.runVisible === false ? [] : [projected] };
    }
    if (text.includes("FROM jobs") && text.includes("unit_index IS NOT NULL") && text.includes("FOR UPDATE")) {
      events.push("select-children");
      return { rows: children.map((child) => ({ ...child })) };
    }
    if (text.startsWith("WITH RECURSIVE") && text.includes("dependents")) {
      events.push("select-dependents");
      return { rows: [] };
    }
    if (text.includes("FROM jobs") && text.includes("FOR UPDATE")) {
      events.push("select-job");
      return { rows: [{ ...job }] };
    }
    if (text.includes("FROM runs") && text.includes("FOR UPDATE")) {
      events.push("lock-run:start");
      releaseRunLock = await acquireRunLock();
      events.push("lock-run:acquired");
      return { rows: run.id === params[0] ? [{ id: run.id }] : [] };
    }
    if (text.startsWith("UPDATE jobs") && text.includes("credits_settled = true") && !text.includes("SET status")) {
      events.push("mark-settled");
      settlementDepth = transactionDepth;
      const target = params[0] === JOB_ID
        ? job
        : children.find((child) => child.id === params[0]);
      if (!target) throw new Error("Unexpected settlement target");
      target.creditsSettled = true;
      return { rows: [] };
    }
    if (text.startsWith("UPDATE jobs") && text.includes("SET cancel_requested = true") && !text.includes("SET status")) {
      events.push("request-cancel");
      const target = params[0] === JOB_ID
        ? job
        : children.find((child) => child.id === params[0]);
      if (!target) throw new Error("Unexpected cancellation target");
      target.cancelRequested = true;
      return { rows: [] };
    }
    if (text.startsWith("UPDATE jobs")) {
      events.push("update-job");
      if (text.includes("status = 'queued'")) {
        job.status = "queued";
        if (text.includes("locked_by = NULL")) job.lockedBy = null;
        if (text.includes("locked_at = NULL")) job.lockedAt = null;
        if (text.includes("heartbeat_at = NULL")) job.heartbeatAt = null;
        job.errorClass = params[0];
        job.lastError = params[1];
        job.lastErrorDetail = params[2];
        job.updatedAt = new Date();
      } else {
        const targetId = params.find((param) => param === JOB_ID || children.some((child) => child.id === param));
        const target = targetId === JOB_ID
          ? job
          : children.find((child) => child.id === targetId);
        if (!target) throw new Error("Unexpected job update target");
        target.status = params[0];
        target.errorClass = params[1];
        target.lastError = params[2];
        target.lockedBy = null;
        target.lockedAt = null;
        target.heartbeatAt = null;
        target.cancelRequested = true;
        target.updatedAt = new Date();
      }
      return { rows: [] };
    }
    if (text.includes("count(*) FILTER")) {
      events.push("count-jobs");
      countCalls += 1;
      const rows = [job, ...children];
      const count = (statuses: string[]): string => String(
        rows.filter((row) => statuses.includes(String(row.status))).length,
      );
      const row = {
        running: count(["running"]),
        paused: count(["paused"]),
        queued: count(["queued"]),
        done: count(["done"]),
        failed: count(["failed", "dead"]),
        cancelled: count(["cancelled"]),
        total: String(rows.length),
      };
      await options.onCount?.(countCalls);
      return { rows: [row] };
    }
    if (text.startsWith("UPDATE runs")) {
      events.push("update-run");
      run.status = params[0];
      run.finishedAt = params[1] ? new Date("2026-11-27T00:00:00.000Z") : null;
      releaseRunLock?.();
      releaseRunLock = undefined;
      return { rows: [] };
    }
    if (text.includes('SELECT initiated_by AS "initiatedBy"')) {
      events.push("select-run-billing");
      return { rows: [{
        initiatedBy: run.initiatedBy,
        createdAt: run.createdAt,
        creditDate: CREDIT_DATE,
      }] };
    }
    if (text.startsWith("UPDATE credits")) {
      events.push("update-credits");
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in finalize fake: ${text}`);
  }

  const chain: FakeDatabase = {
    update(value) {
      mode = "update";
      table = getTableName(value as Parameters<typeof getTableName>[0]);
      return chain;
    },
    set(values) {
      updateValues = values;
      return chain;
    },
    where(value) {
      condition = value;
      return mode === "update" ? Promise.resolve(finishUpdate()) : chain;
    },
    execute,
    async transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
      transactionDepth += 1;
      maxTransactionDepth = Math.max(maxTransactionDepth, transactionDepth);
      try {
        return await operation(chain as unknown as Database);
      } finally {
        transactionDepth -= 1;
      }
    },
  };

  return {
    db: chain as unknown as Database,
    run,
    job,
    children,
    events,
    get maxTransactionDepth() { return maxTransactionDepth; },
    get cancellationDepths() {
      return { ownerLockDepth, settlementDepth, updateDepth };
    },
  };
}

function expectStale(result: FinalizeUnitResult): void {
  expect(result).toMatchObject({ terminal: false, retried: false, spend: 0, refund: 0 });
}

beforeEach(() => {
  creditMocks.settleUnitCredits.mockReset();
  creditMocks.settleUnitCredits.mockResolvedValue(undefined);
  creditMocks.releaseRunReserve.mockReset();
  creditMocks.releaseRunReserve.mockResolvedValue(undefined);
});

describe("finalizeUnit lease fencing", () => {
  it("does not settle or mutate a job finalized by a different lease owner", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, finalizeInput({ workerId: OTHER_WORKER_ID }));

    expectStale(result);
    expect(fake.job).toMatchObject({ status: "running", lockedBy: WORKER_ID, attempts: 2 });
    expect(fake.events).toEqual(["lock-owner-run", "select-job"]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("does not requeue a job when the claim attempt token is stale", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, finalizeInput({
      attempts: 1,
      status: "failed",
      errorClass: "provider_error",
    }));

    expectStale(result);
    expect(fake.job).toMatchObject({ status: "running", lockedBy: WORKER_ID, attempts: 2 });
    expect(fake.events).toEqual(["lock-owner-run", "select-job"]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("reports a reclaimed lease as stale instead of a terminal failure", async () => {
    const fake = fakeDatabase({ job: { status: "queued", lockedBy: null } });

    const result = await finalizeUnit(fake.db, finalizeInput({
      status: "failed",
      errorClass: "provider_error",
    }));

    expectStale(result);
    expect(fake.job).toMatchObject({ status: "queued", lockedBy: null, attempts: 2 });
    expect(fake.events).toEqual(["lock-owner-run", "select-job"]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("locks the visible owning run before locking or mutating the job", async () => {
    const fake = fakeDatabase();

    await finalizeUnit(fake.db, finalizeInput());

    expect(fake.events.slice(0, 2)).toEqual(["lock-owner-run", "select-job"]);
  });

  it("rejects an invisible owning run before touching jobs or credits", async () => {
    const fake = fakeDatabase({ runVisible: false });

    await expect(finalizeUnit(fake.db, finalizeInput())).rejects.toThrow("Job not found");
    expect(fake.job.status).toBe("running");
    expect(fake.events).toEqual(["lock-owner-run"]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("settles a terminal result for the current owner and attempt", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, finalizeInput());

    expect(result).toMatchObject({ terminal: true, retried: false, status: "done", spend: 4 });
    expect(fake.job).toMatchObject({ status: "done", lockedBy: null, completeness: 1 });
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      unitCost: 4,
      spend: 4,
      date: CREDIT_DATE,
      reason: "unit_done",
    });
    expect(fake.run.status).toBe("done");
  });

  it.each(["done", "failed"] as const)(
    "overrides a %s result with zero-spend cancellation after the run marker is durable",
    async (status) => {
      const fake = fakeDatabase({ run: { cancelRequested: true } });

      const result = await finalizeUnit(fake.db, finalizeInput({
        status,
        errorClass: status === "failed" ? "provider_error" : null,
      }));

      expect(result).toMatchObject({
        terminal: true,
        retried: false,
        status: "cancelled",
        completeness: 0,
        spend: 0,
        refund: 4,
      });
      expect(fake.job).toMatchObject({
        status: "cancelled",
        errorClass: "cancelled",
        completeness: 0,
        lockedBy: null,
        creditsSettled: true,
      });
      expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(1);
      expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(fake.db, {
        userId: USER_ID,
        runId: RUN_ID,
        unitCost: 4,
        spend: 0,
        date: CREDIT_DATE,
        reason: "cancelled",
      });
      expect(fake.maxTransactionDepth).toBe(1);
      expect(fake.cancellationDepths).toEqual({
        ownerLockDepth: 1,
        settlementDepth: 1,
        updateDepth: 1,
      });
    },
  );

  it("cancels a materialized pipeline orchestrator and its children at zero spend", async () => {
    const plan = pipelinePlan([2, 1]);
    const fake = fakeDatabase({
      run: { cancelRequested: true },
      job: {
        kind: "pipeline_orchestrator",
        payload: { plan },
        costEstimate: plan.creditsTotal,
      },
      children: [pipelineChild(plan, 0), pipelineChild(plan, 1)],
    });

    const result = await finalizeUnit(fake.db, finalizeInput({ status: "done", completeness: 1 }));

    expect(result).toMatchObject({
      terminal: true,
      retried: false,
      status: "cancelled",
      completeness: 0,
      spend: 0,
      refund: 0,
    });
    expect(fake.job).toMatchObject({
      status: "cancelled",
      errorClass: "cancelled",
      creditsSettled: true,
      lockedBy: null,
    });
    expect(fake.children).toEqual([
      expect.objectContaining({ status: "cancelled", errorClass: "cancelled", creditsSettled: true }),
      expect.objectContaining({ status: "cancelled", errorClass: "cancelled", creditsSettled: true }),
    ]);
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(2);
    for (const [index, unitCost] of [2, 1].entries()) {
      expect(creditMocks.settleUnitCredits).toHaveBeenNthCalledWith(index + 1, fake.db, {
        userId: USER_ID,
        runId: RUN_ID,
        unitCost,
        spend: 0,
        date: CREDIT_DATE,
        reason: "cancelled",
      });
    }
    expect(creditMocks.releaseRunReserve).not.toHaveBeenCalled();
    expect(fake.run.status).toBe("cancelled");
    expect(fake.maxTransactionDepth).toBe(1);
    expect(fake.cancellationDepths.ownerLockDepth).toBe(1);
  });

  it("preserves trusted internal finalization when lease fields are omitted", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, finalizeInput({ workerId: undefined, attempts: undefined }));

    expect(result).toMatchObject({ terminal: true, retried: false, status: "done", spend: 4 });
    expect(fake.job.status).toBe("done");
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledOnce();
  });

  it("ignores caller deferSettlement for an ordinary unit", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, {
      ...finalizeInput(),
      deferSettlement: true,
    } as FinalizeUnitInput);

    expect(result).toMatchObject({ terminal: true, status: "done", spend: 4 });
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledOnce();
  });

  it("does not settle an already-dead unit twice through the trusted internal path", async () => {
    const fake = fakeDatabase({ job: { status: "dead", errorClass: "timeout", creditsSettled: true } });

    const result = await finalizeUnit(fake.db, finalizeInput({
      workerId: undefined,
      attempts: undefined,
      status: "failed",
      errorClass: "timeout",
    }));

    expect(result).toMatchObject({ terminal: true, retried: false, spend: 0, refund: 0 });
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("rejects a stale worker lease even when the job is already dead", async () => {
    const fake = fakeDatabase({ job: { status: "dead", errorClass: "timeout", creditsSettled: true } });

    const result = await finalizeUnit(fake.db, finalizeInput({ status: "failed", errorClass: "timeout" }));

    expectStale(result);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("still requeues a retryable failure for the current owner and attempt", async () => {
    const fake = fakeDatabase();

    const result = await finalizeUnit(fake.db, finalizeInput({
      status: "failed",
      errorClass: "provider_error",
    }));

    expect(result).toMatchObject({ terminal: false, retried: true, status: "failed" });
    expect(fake.job).toMatchObject({
      status: "queued",
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      errorClass: "provider_error",
    });
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  const invalidChildrenCases: Array<{
    name: string;
    prepare: () => { plan: FrozenPipelinePlan; children: Row[]; job?: Partial<Row> };
    message: string;
  }> = [
    {
      name: "project mismatch",
      prepare: () => {
        const plan = { ...pipelinePlan(), context: { projectId: "77777777-7777-4777-8777-777777777777" } };
        return { plan, children: [pipelineChild(plan, 0)] };
      },
      message: "does not match frozen plan",
    },
    {
      name: "orchestrator total mismatch",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 0)], job: { costEstimate: plan.creditsTotal + 1 } };
      },
      message: "does not match frozen plan",
    },
    {
      name: "duplicate position",
      prepare: () => {
        const plan = pipelinePlan();
        return {
          plan,
          children: [pipelineChild(plan, 0), pipelineChild(plan, 0, { id: CHILD_TWO_ID })],
        };
      },
      message: "duplicate unit positions",
    },
    {
      name: "null position",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 0, { unitIndex: null })] };
      },
      message: "duplicate unit positions",
    },
    {
      name: "out-of-range position",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 1, { unitIndex: 2 })] };
      },
      message: "child does not match frozen plan",
    },
    {
      name: "kind mismatch",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 0, { kind: "checks" })] };
      },
      message: "child does not match frozen plan",
    },
    {
      name: "idempotency key mismatch",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 0, { idempotencyKey: "pipeline-unit-0-wrong-key" })] };
      },
      message: "child does not match frozen plan",
    },
    {
      name: "child cost mismatch",
      prepare: () => {
        const plan = pipelinePlan();
        return { plan, children: [pipelineChild(plan, 0, { costEstimate: 3 })] };
      },
      message: "child does not match frozen plan",
    },
  ];

  it.each(invalidChildrenCases)("rejects $name before mutating jobs or credits", async ({ prepare, message }) => {
    const { plan, children, job: jobOverrides } = prepare();
    const fake = fakeDatabase({
      job: {
        kind: "pipeline_orchestrator",
        costEstimate: plan.creditsTotal,
        payload: { plan },
        ...jobOverrides,
      },
      children,
    });

    await expect(finalizeUnit(fake.db, finalizeInput({
      status: "failed",
      errorClass: "validation",
    }))).rejects.toThrow(message);

    expect(fake.events).toEqual(["lock-owner-run", "select-job", "select-children"]);
    expect(fake.job).toMatchObject({ status: "running", creditsSettled: false, lockedBy: WORKER_ID });
    expect(fake.children).toEqual(children);
    expect(fake.run.status).toBe("running");
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
    expect(creditMocks.releaseRunReserve).not.toHaveBeenCalled();
  });

  it("terminalizes and refunds every nonterminal child when the orchestrator fails", async () => {
    const plan = pipelinePlan();
    const fake = fakeDatabase({
      job: { kind: "pipeline_orchestrator", costEstimate: plan.creditsTotal, payload: { plan } },
      children: [
        {
          id: CHILD_ONE_ID,
          unitIndex: 0,
          kind: "crawl",
          idempotencyKey: plan.units[0]!.idempotencyKey,
          status: "running",
          costEstimate: 2,
          creditsSettled: false,
          lockedBy: WORKER_ID,
          errorClass: null,
          completeness: null,
        },
        {
          id: CHILD_TWO_ID,
          unitIndex: 1,
          kind: "report_render",
          idempotencyKey: plan.units[1]!.idempotencyKey,
          status: "queued",
          costEstimate: 1,
          creditsSettled: false,
          lockedBy: null,
          errorClass: null,
          completeness: null,
        },
      ],
    });

    const result = await finalizeUnit(fake.db, finalizeInput({
      status: "failed",
      errorClass: "validation",
    }));

    expect(result).toMatchObject({ terminal: true, status: "failed", spend: 0, refund: 0 });
    expect(fake.job).toMatchObject({ status: "failed", creditsSettled: true, lockedBy: null });
    expect(fake.children).toEqual([
      expect.objectContaining({ id: CHILD_ONE_ID, status: "failed", creditsSettled: true, lockedBy: null }),
      expect.objectContaining({ id: CHILD_TWO_ID, status: "failed", creditsSettled: true, lockedBy: null }),
    ]);
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(2);
    expect(creditMocks.settleUnitCredits).toHaveBeenNthCalledWith(1, fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      unitCost: 2,
      spend: 0,
      date: CREDIT_DATE,
      reason: "dependency_failed",
    });
    expect(creditMocks.settleUnitCredits).toHaveBeenNthCalledWith(2, fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      unitCost: 1,
      spend: 0,
      date: CREDIT_DATE,
      reason: "dependency_failed",
    });
    expect(creditMocks.releaseRunReserve).not.toHaveBeenCalled();
    expect(fake.run.status).toBe("failed");
  });

  it("releases the unrepresented reserve when a legacy partial plan fails", async () => {
    const plan = pipelinePlan();
    const fake = fakeDatabase({
      job: { kind: "pipeline_orchestrator", costEstimate: plan.creditsTotal, payload: { plan } },
      children: [{
        id: CHILD_ONE_ID,
        unitIndex: 0,
        kind: "crawl",
        idempotencyKey: plan.units[0]!.idempotencyKey,
        status: "running",
        costEstimate: 2,
        creditsSettled: false,
        lockedBy: WORKER_ID,
        errorClass: null,
        completeness: null,
      }],
    });

    await expect(finalizeUnit(fake.db, finalizeInput({
      status: "failed",
      errorClass: "validation",
    }))).resolves.toMatchObject({ terminal: true, status: "failed" });

    expect(creditMocks.releaseRunReserve).toHaveBeenCalledWith(fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      amount: 1,
      date: CREDIT_DATE,
      reason: "dependency_failed",
    });
    expect(fake.children[0]).toMatchObject({ status: "failed", creditsSettled: true, lockedBy: null });
    expect(fake.job).toMatchObject({ status: "failed", creditsSettled: true });
  });
});

describe("recomputeRunStatus serialization", () => {
  it("locks the run before counting jobs and updating the aggregate", async () => {
    const fake = fakeDatabase({ job: { status: "done" } });

    await expect(recomputeRunStatus(fake.db, RUN_ID)).resolves.toBe("done");

    expect(fake.events).toEqual(["lock-run:start", "lock-run:acquired", "count-jobs", "update-run"]);
    expect(fake.run.status).toBe("done");
  });

  it("works when called inside an existing transaction", async () => {
    const fake = fakeDatabase({ job: { status: "done" } });

    const status = await fake.db.transaction((tx) => recomputeRunStatus(tx, RUN_ID));

    expect(status).toBe("done");
    expect(fake.run.status).toBe("done");
    expect(fake.events).toEqual(["lock-run:start", "lock-run:acquired", "count-jobs", "update-run"]);
    expect(fake.maxTransactionDepth).toBeGreaterThanOrEqual(2);
  });

  it("serializes a stale aggregate behind the run lock", async () => {
    const firstCountStarted = deferred();
    const allowFirstCount = deferred();
    const fake = fakeDatabase({
      onCount: async (count) => {
        if (count !== 1) return;
        firstCountStarted.resolve();
        await allowFirstCount.promise;
      },
    });

    const first = recomputeRunStatus(fake.db, RUN_ID);
    await firstCountStarted.promise;
    fake.job.status = "done";
    const second = recomputeRunStatus(fake.db, RUN_ID);
    await Promise.resolve();

    try {
      expect(fake.events.filter((event) => event === "count-jobs")).toHaveLength(1);
      expect(fake.run.status).toBe("running");
    } finally {
      allowFirstCount.resolve();
      await Promise.allSettled([first, second]);
    }

    await expect(first).resolves.toBe("running");
    await expect(second).resolves.toBe("done");
    expect(fake.run.status).toBe("done");
    expect(fake.events).toEqual([
      "lock-run:start",
      "lock-run:acquired",
      "count-jobs",
      "lock-run:start",
      "update-run",
      "lock-run:acquired",
      "count-jobs",
      "update-run",
    ]);
  });
});
