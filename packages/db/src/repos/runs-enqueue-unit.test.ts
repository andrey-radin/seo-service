import { getTableColumns, getTableName, type SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnqueueRunInput, FrozenPipelinePlan } from "@seo/shared";
import type * as ClientModule from "../client";
import type * as CreditsModule from "./credits";
import { jobs } from "../schema";
import {
  EnqueueValidationError,
  enqueueRun,
  enqueueUnit,
  type EnqueueUnitParams,
} from "./runs";

type Database = ClientModule.Database;

const creditMocks = vi.hoisted(() => ({ reserveCredits: vi.fn(), getCreditsState: vi.fn() }));

vi.mock("./credits", async (importOriginal) => ({
  ...await importOriginal<typeof CreditsModule>(),
  reserveCredits: creditMocks.reserveCredits,
  getCreditsState: creditMocks.getCreditsState,
}));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER_USER_ID = "66666666-6666-4666-8666-666666666666";
const PROJECT_ID = "77777777-7777-4777-8777-777777777777";
const DEPENDENCY_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DEPENDENCY_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RUN_CREDIT_DATE = "2026-11-27";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const EXISTING_JOB_ID = "99999999-9999-4999-8999-999999999999";
const WINNER_JOB_ID = "55555555-5555-4555-8555-555555555555";
const UNIT_IDEMPOTENCY_KEY = "unit-2-idempotency-key";
const IDENTITY_MISMATCH_MESSAGE =
  `Unit idempotency key ${UNIT_IDEMPOTENCY_KEY} already belongs to a different unit specification`;

const jobPropertyByColumnName = new Map(
  Object.entries(getTableColumns(jobs)).map(([property, column]) => [column.name, property]),
);
const jobUniqueColumnNames = getTableConfig(jobs).indexes
  .filter((index) => index.config.unique)
  .flatMap((index) => index.config.columns)
  .map((column) => {
    if (!("name" in column) || typeof column.name !== "string") {
      throw new Error("The jobs unique index must use named columns");
    }
    return column.name;
  });

function params(overrides: Partial<EnqueueUnitParams> = {}): EnqueueUnitParams {
  return {
    runId: RUN_ID,
    kind: "content_verify",
    lane: "service",
    payload: { contentId: "content-1", versionId: "version-1" },
    unitIndex: 2,
    dependsOn: [DEPENDENCY_1, DEPENDENCY_2],
    idempotencyKey: UNIT_IDEMPOTENCY_KEY,
    method: "cloud",
    costEstimate: 2,
    actorUserId: USER_ID,
    dailyCreditLimit: 100,
    creditDate: RUN_CREDIT_DATE,
    ...overrides,
  };
}

function storedJob(overrides: Record<string, unknown> = {}) {
  const input = params();
  return {
    id: JOB_ID,
    runId: RUN_ID,
    kind: input.kind,
    payload: input.payload,
    lane: input.lane,
    method: input.method,
    unitIndex: input.unitIndex,
    dependsOn: input.dependsOn,
    idempotencyKey: input.idempotencyKey,
    status: "queued",
    costEstimate: input.costEstimate,
    ...overrides,
  };
}

function frozenPlan(overrides: Partial<FrozenPipelinePlan> = {}): FrozenPipelinePlan {
  const unit: FrozenPipelinePlan["units"][number] = {
    kind: "content_verify",
    payload: { contentId: "content-1", versionId: "version-1" },
    laneContext: {},
    method: "cloud",
    unitIndex: 0,
    idempotencyKey: "planned-unit-0-idempotency-key",
    costEstimate: 2,
    costUsdEstimate: 0,
  };
  return {
    templateId: "quick_audit",
    specId: "F-T1-14",
    titleRu: "Быстрый аудит",
    input: {},
    context: { projectId: null },
    steps: [{
      stepId: "verify",
      order: 0,
      kind: unit.kind,
      toolId: "content_verify",
      dependsOn: [],
      unitIndex: 0,
    }],
    units: [unit],
    creditsTotal: 2,
    costUsdTotal: 0,
    ...overrides,
  };
}

/** Stateful fake for the Drizzle surface used by enqueueUnit, including its unique key. */
function fakeDatabase(options: {
  status?: string;
  existing?: Record<string, unknown>;
  commitWinnerBeforeInsert?: () => Record<string, unknown>;
  manifest?: Record<string, unknown>;
  projectId?: string | null;
  creditDate?: string;
  initiatedBy?: string;
  cancelRequested?: boolean;
} = {}) {
  if (jobUniqueColumnNames.length === 0) throw new Error("jobs must have a unique index");
  let run: Record<string, unknown> = {
    id: RUN_ID,
    projectId: options.projectId ?? null,
    kind: "pipeline",
    status: options.status ?? "running",
    cancelRequested: options.cancelRequested ?? false,
    manifest: options.manifest ?? { creditDate: options.creditDate ?? RUN_CREDIT_DATE },
    creditsReserved: 10,
    initiatedBy: options.initiatedBy ?? USER_ID,
    createdAt: new Date("2026-11-26T21:00:00.000Z"),
  };
  const jobRows: Record<string, unknown>[] = options.existing ? [options.existing] : [];
  const locks: Array<{ table: string; strength: string }> = [];
  const conflictTargets: string[][] = [];
  let sequence = 0;
  let mode: "select" | "insert" | "update" | null = null;
  let selection: Record<string, unknown> | undefined;
  let table = "";
  let condition: SQL | undefined;
  let insertValues: Record<string, unknown> | undefined;
  let updateValues: Record<string, unknown> | undefined;
  let conflictTarget: string[] | null = null;
  let committedWinner: Record<string, unknown>[] = [];
  const dialect = new PgDialect();
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};

  function statementParams(): unknown[] {
    return condition ? dialect.sqlToQuery(condition).params : [];
  }

  function projectRow(row: Record<string, unknown>): Record<string, unknown> {
    if (!selection) return { ...row };
    return Object.fromEntries(Object.keys(selection).map((key) => [key, row[key]]));
  }

  function finishSelect(): Record<string, unknown>[] {
    const values = statementParams();
    if (table === "runs") {
      return values[0] === RUN_ID && run ? [projectRow(run)] : [];
    }
    if (table === "jobs") {
      if (typeof values[1] === "number") {
        const indices = values.slice(1).filter((value): value is number => typeof value === "number");
        return jobRows
          .filter((row) => row.runId === values[0] && indices.includes(Number(row.unitIndex)))
          .map(projectRow);
      }
      const match = jobRows.find((row) => row.runId === values[0] && row.idempotencyKey === values[1]);
      return match ? [projectRow(match)] : [];
    }
    throw new Error(`Unexpected select table ${table}`);
  }

  function finishUpdate(): Record<string, unknown>[] {
    if (table !== "runs" || statementParams()[0] !== RUN_ID || !updateValues) {
      throw new Error("Unexpected update in enqueueUnit fake");
    }
    const amount = dialect.sqlToQuery(updateValues.creditsReserved as SQL).params[0];
    run = { ...run, ...updateValues, creditsReserved: Number(run.creditsReserved) + Number(amount) };
    return [{ ...run }];
  }

  function finishInsert(): Array<{ id: string }> {
    if (!insertValues) throw new Error("Missing insert values");
    const winner = options.commitWinnerBeforeInsert?.();
    if (winner) {
      // Simulate a competing writer committing after our lookup. Its row must
      // survive rollback of the losing enqueue transaction.
      jobRows.push(winner);
      committedWinner.push(winner);
    }
    const duplicate = jobRows.find((row) => jobUniqueColumnNames.every((columnName) => {
      const property = jobPropertyByColumnName.get(columnName);
      if (!property) throw new Error(`Missing jobs column ${columnName}`);
      return row[property] === insertValues?.[property];
    }));
    if (duplicate) {
      const target = conflictTarget;
      const handlesUniqueConflict = target !== null
        && target.length === jobUniqueColumnNames.length
        && jobUniqueColumnNames.every((columnName) => target.includes(columnName));
      if (!handlesUniqueConflict) {
        throw Object.assign(
          new Error("duplicate key value violates unique constraint jobs_run_idempotency_uq"),
          { code: "23505", constraint: "jobs_run_idempotency_uq" },
        );
      }
      return [];
    }
    sequence += 1;
    const id = sequence === 1 ? JOB_ID : `44444444-4444-4444-8444-${String(sequence).padStart(12, "0")}`;
    jobRows.push({ id, status: "queued", ...insertValues });
    return [{ id }];
  }

  chain.select = vi.fn((value?: Record<string, unknown>) => {
    selection = value;
    mode = "select";
    return chain;
  });
  chain.from = vi.fn((value: unknown) => { table = getTableName(value as Parameters<typeof getTableName>[0]); return chain; });
  chain.where = vi.fn((value: SQL) => { condition = value; return chain; });
  chain.limit = vi.fn(() => chain);
  chain.for = vi.fn((strength: string) => {
    locks.push({ table, strength });
    return Promise.resolve(finishSelect());
  });
  chain.then = vi.fn((resolve: (value: Record<string, unknown>[]) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(mode === "select" ? finishSelect() : finishUpdate()).then(resolve, reject));
  chain.insert = vi.fn((value: unknown) => {
    mode = "insert";
    table = getTableName(value as Parameters<typeof getTableName>[0]);
    conflictTarget = null;
    return chain;
  });
  chain.values = vi.fn((value: Record<string, unknown>) => { insertValues = value; return chain; });
  chain.onConflictDoNothing = vi.fn((config?: { target?: unknown }) => {
    const target = config?.target;
    conflictTarget = (Array.isArray(target) ? target : target === undefined ? [] : [target]).map((column) => {
      if (typeof column !== "object" || column === null || !("name" in column) || typeof column.name !== "string") {
        throw new Error("Unsupported jobs conflict target");
      }
      return column.name;
    });
    conflictTargets.push([...conflictTarget]);
    return chain;
  });
  chain.returning = vi.fn(() => Promise.resolve(finishInsert()));
  chain.update = vi.fn((value: unknown) => {
    mode = "update";
    table = getTableName(value as Parameters<typeof getTableName>[0]);
    return chain;
  });
  chain.set = vi.fn((value: Record<string, unknown>) => { updateValues = value; return chain; });
  chain.transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => {
    const previousRun = run;
    const previousJobs = [...jobRows];
    committedWinner = [];
    try {
      return await operation(chain);
    } catch (error) {
      run = previousRun;
      jobRows.splice(0, jobRows.length, ...previousJobs, ...committedWinner);
      throw error;
    }
  });

  return {
    db: chain as unknown as Database,
    jobRows,
    locks,
    conflictTargets,
    getRun: () => ({ ...run }),
    insert: chain.insert,
    update: chain.update,
    onConflictDoNothing: chain.onConflictDoNothing,
  };
}

async function expectIdentityMismatch(result: Promise<string>): Promise<void> {
  await expect(result).rejects.toBeInstanceOf(EnqueueValidationError);
  await expect(result).rejects.toMatchObject({ message: IDENTITY_MISMATCH_MESSAGE });
}

beforeEach(() => {
  creditMocks.reserveCredits.mockReset();
  creditMocks.reserveCredits.mockResolvedValue({ reserved: 12 });
  creditMocks.getCreditsState.mockReset();
  creditMocks.getCreditsState.mockResolvedValue({
    date: RUN_CREDIT_DATE,
    used: 0,
    reserved: 10,
    dailyLimit: 100,
    available: 90,
  });
});

describe("enqueueUnit server-side boundaries", () => {
  it("ignores a caller lane when reusing an idempotent unit", async () => {
    const fake = fakeDatabase({ existing: storedJob() });

    await expect(enqueueUnit(fake.db, params({ lane: "browser" }))).resolves.toBe(JOB_ID);
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.jobRows[0]?.lane).toBe("service");
  });

  it("derives lane from kind and lane context instead of a caller override", async () => {
    const fake = fakeDatabase();

    await enqueueUnit(fake.db, params({
      kind: "crawl",
      lane: "service",
      method: undefined,
      laneContext: { renderJs: true },
    }));

    expect(fake.jobRows[0]).toMatchObject({ kind: "crawl", lane: "browser", method: null });
  });

  it("takes billing identity, credit date and daily limit from the locked run and credits state", async () => {
    const fake = fakeDatabase({ creditDate: "2026-11-20" });
    creditMocks.getCreditsState.mockResolvedValueOnce({
      date: "2026-11-20",
      used: 3,
      reserved: 10,
      dailyLimit: 25,
      available: 12,
    });

    await enqueueUnit(fake.db, params({
      actorUserId: OTHER_USER_ID,
      creditDate: "2030-01-01",
      dailyCreditLimit: 1_000_000,
    }));

    expect(creditMocks.getCreditsState).toHaveBeenCalledWith(fake.db, USER_ID, "2026-11-20");
    expect(creditMocks.reserveCredits).toHaveBeenCalledWith(fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      amount: 2,
      dailyLimit: 25,
      date: "2026-11-20",
    });
  });

  it.each([
    ["idempotency key", { idempotencyKey: "short" }],
    ["dependency UUID", { dependsOn: ["job-1"] }],
    ["credit estimate", { costEstimate: -1 }],
  ] satisfies Array<[string, Partial<EnqueueUnitParams>]>)("rejects an invalid %s before writing", async (_name, override) => {
    const fake = fakeDatabase();

    await expect(enqueueUnit(fake.db, params(override))).rejects.toBeInstanceOf(EnqueueValidationError);
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a frozen plan whose project differs from the locked run", async () => {
    const fake = fakeDatabase({ projectId: PROJECT_ID });
    const plan = frozenPlan({ context: { projectId: null } });
    const input = {
      ...params({
        unitIndex: 0,
        dependsOn: undefined,
        idempotencyKey: plan.units[0]!.idempotencyKey,
      }),
      pipelinePlan: plan,
    };

    await expect(enqueueUnit(fake.db, input)).rejects.toThrow("Frozen pipeline plan project does not match run");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a unit that does not match the supplied frozen plan", async () => {
    const plan = frozenPlan();
    const fake = fakeDatabase({ manifest: { creditDate: RUN_CREDIT_DATE, pipelinePlan: plan } });
    const input = {
      ...params({
        kind: "content_gate",
        unitIndex: 0,
        dependsOn: undefined,
        idempotencyKey: plan.units[0]!.idempotencyKey,
      }),
      pipelinePlan: plan,
    };

    await expect(enqueueUnit(fake.db, input)).rejects.toThrow("Unit does not match frozen pipeline plan");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects dependencies that do not match the supplied frozen plan", async () => {
    const dependency = storedJob({
      id: DEPENDENCY_1,
      kind: "content_verify",
      unitIndex: 0,
      idempotencyKey: "dependency-unit-idempotency-key",
    });
    const plannedDependent: FrozenPipelinePlan["units"][number] = {
      kind: "content_gate",
      payload: { contentId: "content-1", versionId: "version-1" },
      laneContext: {},
      unitIndex: 1,
      dependsOn: [0],
      idempotencyKey: "dependent-unit-idempotency-key",
      costEstimate: 0,
      costUsdEstimate: 0,
    };
    const plan = frozenPlan({
      steps: [
        { stepId: "verify", order: 0, kind: "content_verify", toolId: "content_verify", dependsOn: [], unitIndex: 0 },
        { stepId: "gate", order: 1, kind: "content_gate", toolId: "content_gate", dependsOn: ["verify"], unitIndex: 1 },
      ],
      units: [frozenPlan().units[0]!, plannedDependent],
    });
    const fake = fakeDatabase({
      existing: dependency,
      manifest: { creditDate: RUN_CREDIT_DATE, pipelinePlan: plan },
    });
    const input = {
      ...params({
        kind: "content_gate",
        method: undefined,
        unitIndex: 1,
        dependsOn: [DEPENDENCY_2],
        idempotencyKey: plannedDependent.idempotencyKey,
        costEstimate: 0,
      }),
      pipelinePlan: plan,
    };

    await expect(enqueueUnit(fake.db, input)).rejects.toThrow("Unit does not match frozen pipeline plan");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a supplied plan when the run has no immutable plan snapshot", async () => {
    const fake = fakeDatabase();
    const plan = frozenPlan();
    const input = {
      ...params({
        unitIndex: 0,
        dependsOn: undefined,
        idempotencyKey: plan.units[0]!.idempotencyKey,
      }),
      pipelinePlan: plan,
    };

    await expect(enqueueUnit(fake.db, input)).rejects.toThrow("does not match run");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a supplied plan that differs from the plan frozen on the run", async () => {
    const storedPlan = frozenPlan();
    const fake = fakeDatabase({ manifest: { creditDate: RUN_CREDIT_DATE, pipelinePlan: storedPlan } });
    const input = {
      ...params({
        unitIndex: 0,
        dependsOn: undefined,
        idempotencyKey: storedPlan.units[0]!.idempotencyKey,
      }),
      pipelinePlan: frozenPlan({ templateId: "other_template" }),
    };

    await expect(enqueueUnit(fake.db, input)).rejects.toThrow("Supplied pipeline plan does not match run");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a mismatched frozen plan before enqueueRun writes anything", async () => {
    const plan = frozenPlan({ context: { projectId: PROJECT_ID } });
    const transaction = vi.fn(async () => { throw new Error("enqueueRun must not write"); });
    const db = {
      execute: vi.fn().mockResolvedValue({ rows: [{ busy: false }] }),
      transaction,
    } as unknown as Database;
    const input: EnqueueRunInput = {
      kind: "pipeline",
      projectId: null,
      toolId: "pipeline:quick_audit",
      initiatedBy: USER_ID,
      method: "cloud",
      manifest: { pipelinePlan: plan },
      units: plan.units,
    };

    await expect(enqueueRun(db, { userId: USER_ID, workspaceId: WORKSPACE_ID, role: "user" }, input, {
      dailyCreditLimit: 100,
      cloudSearchAvailable: true,
    })).rejects.toThrow("Frozen pipeline plan project does not match run");
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe("enqueueUnit idempotent resume", () => {
  it("locks the run and reuses an existing unit without reserving credits twice", async () => {
    const fake = fakeDatabase();

    const first = await enqueueUnit(fake.db, params());
    expect(first).toBe(JOB_ID);
    expect(fake.jobRows.map((row) => row.id)).toEqual([JOB_ID]);

    const second = await enqueueUnit(fake.db, params());

    expect(second).toBe(JOB_ID);
    expect(fake.insert).toHaveBeenCalledOnce();
    expect(fake.jobRows).toHaveLength(1);
    expect(creditMocks.reserveCredits).toHaveBeenCalledOnce();
    expect(creditMocks.reserveCredits).toHaveBeenCalledWith(fake.db, {
      userId: USER_ID,
      runId: RUN_ID,
      amount: 2,
      dailyLimit: 100,
      date: "2026-11-27",
    });
    expect(fake.getRun().creditsReserved).toBe(12);
    expect(fake.locks).toContainEqual({ table: "runs", strength: "update" });
  });

  it("returns the UUID of an existing job without inserting or reserving again", async () => {
    const existing = storedJob({ id: EXISTING_JOB_ID });
    const fake = fakeDatabase({ existing });

    const jobId = await enqueueUnit(fake.db, params());

    expect(jobId).toBe(EXISTING_JOB_ID);
    expect(jobId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(fake.jobRows).toEqual([existing]);
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
    expect(fake.getRun().creditsReserved).toBe(10);
  });

  it.each([
    ["payload", { payload: { contentId: "different" } }],
    ["kind", { kind: "content_gate" }],
    ["method", { method: "browser" }],
    ["unit index", { unitIndex: 3 }],
    ["dependencies", { dependsOn: [DEPENDENCY_2, DEPENDENCY_1] }],
    ["cost estimate", { costEstimate: 3 }],
  ] satisfies Array<[string, Partial<EnqueueUnitParams>]>)("rejects a reused idempotency key with a different %s before any write", async (_name, override) => {
    const fake = fakeDatabase({ existing: storedJob() });

    await expectIdentityMismatch(enqueueUnit(fake.db, params(override)));
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("returns the winning job when a conflict appears between lookup and insert", async () => {
    const winner = storedJob({ id: WINNER_JOB_ID });
    const fake = fakeDatabase({ commitWinnerBeforeInsert: () => winner });

    await expect(enqueueUnit(fake.db, params())).resolves.toBe(WINNER_JOB_ID);
    expect(fake.jobRows).toEqual([winner]);
    expect(fake.onConflictDoNothing).toHaveBeenCalledOnce();
    expect(fake.conflictTargets).toEqual([["run_id", "idempotency_key"]]);
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a race winner with a different payload without reserving credits", async () => {
    const winner = storedJob({
      id: WINNER_JOB_ID,
      payload: { contentId: "winner-content", versionId: "version-1" },
    });
    const fake = fakeDatabase({ commitWinnerBeforeInsert: () => winner });

    await expectIdentityMismatch(enqueueUnit(fake.db, params()));
    expect(fake.insert).toHaveBeenCalledOnce();
    expect(fake.conflictTargets).toEqual([["run_id", "idempotency_key"]]);
    expect(fake.jobRows).toEqual([winner]);
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("ignores a caller attempt to disable billing for an unplanned positive-cost unit", async () => {
    const fake = fakeDatabase();
    const callerControlled = { ...params(), reserveCredits: false } as unknown as EnqueueUnitParams;

    await expect(enqueueUnit(fake.db, callerControlled)).resolves.toBe(JOB_ID);
    expect(fake.jobRows).toHaveLength(1);
    expect(creditMocks.reserveCredits).toHaveBeenCalledOnce();
    expect(fake.getRun().creditsReserved).toBe(12);
  });

  it("enqueues a unit covered by the stored run plan without reserving credits again", async () => {
    const plan = frozenPlan();
    const fake = fakeDatabase({ manifest: { creditDate: RUN_CREDIT_DATE, pipelinePlan: plan } });
    const plannedParams = params({
      unitIndex: 0,
      dependsOn: undefined,
      idempotencyKey: plan.units[0]!.idempotencyKey,
    });

    await expect(enqueueUnit(fake.db, plannedParams)).resolves.toBe(JOB_ID);
    expect(fake.jobRows).toHaveLength(1);
    expect(fake.jobRows[0]).toMatchObject({ id: JOB_ID, costEstimate: 2 });
    expect(fake.update).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
    expect(fake.getRun().creditsReserved).toBe(10);
  });

  it("does not treat a missing credits row as an implicit zero limit", async () => {
    const fake = fakeDatabase();
    creditMocks.getCreditsState.mockResolvedValueOnce(null);

    await expect(enqueueUnit(fake.db, params())).rejects.toThrow("Credits state not found");
    expect(fake.jobRows).toHaveLength(0);
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects even an idempotent enqueue after durable run cancellation", async () => {
    const fake = fakeDatabase({ cancelRequested: true, existing: storedJob() });

    await expect(enqueueUnit(fake.db, params())).rejects.toThrow("Run cancellation requested");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it.each(["done", "partial", "failed", "cancelled"] as const)("rejects enqueue into a %s run", async (status) => {
    const fake = fakeDatabase({ status });

    await expect(enqueueUnit(fake.db, params())).rejects.toThrow(`Run is terminal (${status})`);
    expect(fake.insert).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rolls back the inserted unit when credit reservation fails", async () => {
    const fake = fakeDatabase();
    creditMocks.reserveCredits.mockRejectedValueOnce(new Error("credits exhausted"));

    await expect(enqueueUnit(fake.db, params())).rejects.toThrow("credits exhausted");
    expect(fake.jobRows).toHaveLength(0);
  });
});

describe("enqueueRun atomic plan creation", () => {
  it("rejects pipeline units that differ from the frozen plan beyond kind and cost", async () => {
    const plan = frozenPlan();
    const transaction = vi.fn(async () => { throw new Error("enqueueRun must not write"); });
    const db = {
      execute: vi.fn().mockResolvedValue({ rows: [{ busy: false }] }),
      transaction,
    } as unknown as Database;
    const input: EnqueueRunInput = {
      kind: "pipeline",
      projectId: null,
      toolId: "pipeline:quick_audit",
      initiatedBy: USER_ID,
      method: "cloud",
      manifest: { pipelinePlan: plan },
      units: [{ ...plan.units[0]!, payload: { contentId: "tampered", versionId: "version-1" } }],
    };

    await expect(enqueueRun(db, { userId: USER_ID, workspaceId: WORKSPACE_ID, role: "user" }, input, {
      dailyCreditLimit: 100,
      cloudSearchAvailable: true,
    })).rejects.toThrow("pipeline units do not match frozen plan");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rolls back the run and every earlier chunk when a later job insert fails", async () => {
    const state = { runRows: [] as Array<Record<string, unknown>>, jobRows: [] as Array<Record<string, unknown>> };
    let transactions = 0;
    let jobInserts = 0;
    let mode: "insert" | "update" | null = null;
    let table = "";
    let values: Record<string, unknown> | undefined;
    const chain: Record<string, ReturnType<typeof vi.fn>> = {};
    chain.insert = vi.fn((value: unknown) => {
      mode = "insert";
      table = getTableName(value as Parameters<typeof getTableName>[0]);
      return chain;
    });
    chain.values = vi.fn((value: Record<string, unknown>) => { values = value; return chain; });
    chain.returning = vi.fn(async () => {
      if (table === "jobs") {
        jobInserts += 1;
        if (jobInserts === 2) throw new Error("job insert failed");
        const rows = values as unknown as Array<Record<string, unknown>>;
        state.jobRows.push(...rows);
        return rows.map((row) => ({ id: row.id, unitIndex: row.unitIndex }));
      }
      return [];
    });
    chain.update = vi.fn((value: unknown) => {
      mode = "update";
      table = getTableName(value as Parameters<typeof getTableName>[0]);
      return chain;
    });
    chain.set = vi.fn(() => chain);
    chain.where = vi.fn(() => Promise.resolve([]));
    chain.then = vi.fn((resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) => {
      if (mode === "insert" && table === "runs") {
        state.runRows.push(values!);
        return Promise.resolve([]).then(resolve, reject);
      }
      return Promise.resolve([]).then(resolve, reject);
    });
    const db = {
      execute: vi.fn().mockResolvedValue({ rows: [{ busy: false }] }),
      transaction: vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => {
        transactions += 1;
        const snapshot = {
          runRows: [...state.runRows],
          jobRows: [...state.jobRows],
        };
        try {
          return await operation(chain);
        } catch (error) {
          state.runRows = snapshot.runRows;
          state.jobRows = snapshot.jobRows;
          throw error;
        }
      }),
    } as unknown as Database;
    const unit = {
      kind: "content_verify" as const,
      payload: { contentId: "content-1", versionId: "version-1" },
      costEstimate: 0,
    };
    const input: EnqueueRunInput = {
      kind: "tool",
      projectId: null,
      toolId: "content:verify",
      initiatedBy: USER_ID,
      method: "cloud",
      units: [unit, { ...unit, payload: { contentId: "content-2", versionId: "version-2" } }],
    };

    await expect(enqueueRun(db, { userId: USER_ID, workspaceId: WORKSPACE_ID, role: "user" }, input, {
      dailyCreditLimit: 100,
      cloudSearchAvailable: true,
      chunkSizeOverride: 1,
    })).rejects.toThrow("job insert failed");
    expect(transactions).toBe(1);
    expect(state.runRows).toEqual([]);
    expect(state.jobRows).toEqual([]);
  });
});
