import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FrozenPipelinePlan } from "@seo/shared";
import type { Database } from "../client";
import type * as CreditsModule from "./credits";
import { jobs, runs } from "../schema";
import { enqueuePipelinePlan } from "./runs";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "77777777-7777-4777-8777-777777777777";

const creditMocks = vi.hoisted(() => ({ reserveCredits: vi.fn(), getCreditsState: vi.fn() }));
vi.mock("./credits", async (importOriginal) => ({
  ...await importOriginal<typeof CreditsModule>(),
  reserveCredits: creditMocks.reserveCredits,
  getCreditsState: creditMocks.getCreditsState,
}));

function plan(): FrozenPipelinePlan {
  const units: FrozenPipelinePlan["units"] = [
    {
      kind: "crawl",
      payload: { url: "https://example.ru/" },
      laneContext: { renderJs: true },
      method: "browser",
      unitIndex: 0,
      idempotencyKey: "pipeline-unit-0-idempotency",
      costEstimate: 2,
      costUsdEstimate: 0.01,
    },
    {
      kind: "content_gate",
      payload: { contentId: "content-1" },
      laneContext: {},
      unitIndex: 1,
      dependsOn: [0],
      idempotencyKey: "pipeline-unit-1-idempotency",
      costEstimate: 0,
      costUsdEstimate: 0,
    },
    {
      kind: "report_render",
      payload: { format: "md" },
      laneContext: {},
      unitIndex: 2,
      dependsOn: [0, 1],
      idempotencyKey: "pipeline-unit-2-idempotency",
      costEstimate: 1,
      costUsdEstimate: 0,
    },
  ];
  return {
    templateId: "quick_audit",
    specId: "F-T1-14",
    titleRu: "Быстрый аудит",
    input: {},
    context: { projectId: PROJECT_ID },
    steps: units.map((unit, index) => ({
      stepId: `step-${index}`,
      order: index,
      kind: unit.kind,
      toolId: unit.kind,
      dependsOn: (unit.dependsOn ?? []).map((dependency) => `step-${dependency}`),
      unitIndex: index,
    })),
    units,
    creditsTotal: 3,
    costUsdTotal: 0.01,
  };
}

function chunkedPlan(): FrozenPipelinePlan {
  const units: FrozenPipelinePlan["units"] = Array.from({ length: 1001 }, (_, unitIndex) => ({
    kind: "report_render",
    payload: { format: "md" },
    laneContext: {},
    unitIndex,
    idempotencyKey: `pipeline-unit-${unitIndex}-idempotency`,
    costEstimate: 0,
    costUsdEstimate: 0,
  }));
  return {
    templateId: "quick_audit",
    specId: "F-T1-14",
    titleRu: "Быстрый аудит",
    input: {},
    context: { projectId: PROJECT_ID },
    steps: units.map((unit, unitIndex) => ({
      stepId: `step-${unitIndex}`,
      order: unitIndex,
      kind: unit.kind,
      toolId: unit.kind,
      dependsOn: [],
      unitIndex,
    })),
    units,
    creditsTotal: 0,
    costUsdTotal: 0,
  };
}

function storedChild(plan: FrozenPipelinePlan, unitIndex: number, id: string): Record<string, unknown> {
  const unit = plan.units[unitIndex]!;
  return {
    id,
    runId: RUN_ID,
    kind: unit.kind,
    payload: unit.payload,
    lane: unit.method === "browser" ? "browser" : "service",
    method: unit.method ?? null,
    unitIndex,
    dependsOn: null,
    idempotencyKey: unit.idempotencyKey,
    status: "queued",
    costEstimate: unit.costEstimate,
  };
}

function fakeDatabase(options: {
  storedPlan?: FrozenPipelinePlan;
  status?: string;
  failInsert?: boolean;
  failInsertAt?: number;
  initialJobs?: Array<Record<string, unknown>>;
  cancelRequested?: boolean;
} = {}) {
  const storedPlan = options.storedPlan ?? plan();
  const run = {
    id: RUN_ID,
    projectId: PROJECT_ID,
    status: options.status ?? "running",
    cancelRequested: options.cancelRequested ?? false,
    manifest: { pipelinePlan: storedPlan },
    initiatedBy: USER_ID,
    creditsReserved: storedPlan.creditsTotal,
  };
  const jobRows: Array<Record<string, unknown>> = (options.initialJobs ?? []).map((row) => ({ ...row }));
  const locks: Array<{ table: string; strength: string }> = [];
  let table = "";
  let selection: Record<string, unknown> | undefined;
  let condition: SQL | undefined;
  let values: Array<Record<string, unknown>> | undefined;
  let idSequence = 0;
  let insertCalls = 0;
  const dialect = new PgDialect();
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};

  function projectRow(row: Record<string, unknown>): Record<string, unknown> {
    if (!selection) return { ...row };
    return Object.fromEntries(Object.keys(selection).map((key) => [key, row[key]]));
  }

  function selectedRows(): Array<Record<string, unknown>> {
    const params = condition ? dialect.sqlToQuery(condition).params : [];
    if (table === getTableName(runs)) return params[0] === RUN_ID ? [projectRow(run)] : [];
    if (table === getTableName(jobs)) {
      return jobRows
        .filter((row) => row.runId === params[0] && row.unitIndex !== null)
        .map(projectRow);
    }
    throw new Error(`Unexpected select table ${table}`);
  }

  chain.select = vi.fn((value?: Record<string, unknown>) => {
    selection = value;
    return chain;
  });
  chain.from = vi.fn((value: unknown) => { table = getTableName(value as Parameters<typeof getTableName>[0]); return chain; });
  chain.where = vi.fn((value: SQL) => { condition = value; return chain; });
  chain.limit = vi.fn(() => chain);
  chain.for = vi.fn((strength: string) => {
    locks.push({ table, strength });
    return Promise.resolve(selectedRows());
  });
  chain.then = vi.fn((resolve: (rows: Array<Record<string, unknown>>) => unknown, reject: (error: unknown) => unknown) =>
    Promise.resolve(selectedRows()).then(resolve, reject));
  chain.insert = vi.fn((value: unknown) => {
    table = getTableName(value as Parameters<typeof getTableName>[0]);
    return chain;
  });
  chain.values = vi.fn((input: Array<Record<string, unknown>>) => { values = input; return chain; });
  chain.returning = vi.fn(async () => {
    insertCalls += 1;
    if (options.failInsert || options.failInsertAt === insertCalls) throw new Error("plan insert failed");
    if (!values) throw new Error("Missing insert values");
    const inserted = values.map((row) => {
      idSequence += 1;
      return {
        ...row,
        id: row.id ?? `99999999-9999-4999-8999-${String(idSequence).padStart(12, "0")}`,
        status: "queued",
      };
    });
    jobRows.push(...inserted);
    return inserted.map((row) => ({ id: row.id }));
  });
  chain.transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => {
    const before = [...jobRows];
    try {
      return await operation(chain);
    } catch (error) {
      jobRows.splice(0, jobRows.length, ...before);
      throw error;
    }
  });

  return { db: chain as unknown as Database, jobRows, locks, insert: chain.insert };
}

beforeEach(() => {
  creditMocks.reserveCredits.mockReset();
  creditMocks.getCreditsState.mockReset();
});

describe("enqueuePipelinePlan", () => {
  it("rejects materialization after durable run cancellation without inserting children", async () => {
    const frozen = plan();
    const fake = fakeDatabase({ storedPlan: frozen, cancelRequested: true });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen }))
      .rejects.toThrow("Run cancellation requested");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.jobRows).toEqual([]);
  });

  it("locks the run and inserts every planned unit with server-derived lanes and dependencies", async () => {
    const frozen = plan();
    const fake = fakeDatabase({ storedPlan: frozen });

    const result = await enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen });

    expect(result.map((entry) => entry.unitIndex)).toEqual([0, 1, 2]);
    expect(new Set(result.map((entry) => entry.jobId)).size).toBe(3);
    expect(fake.locks).toEqual([{ table: getTableName(runs), strength: "update" }]);
    expect(fake.jobRows).toEqual([
      expect.objectContaining({
        id: result[0]!.jobId,
        runId: RUN_ID,
        kind: "crawl",
        payload: { url: "https://example.ru/" },
        lane: "browser",
        method: "browser",
        unitIndex: 0,
        dependsOn: null,
        idempotencyKey: "pipeline-unit-0-idempotency",
        status: "queued",
        costEstimate: 2,
      }),
      expect.objectContaining({
        id: result[1]!.jobId,
        runId: RUN_ID,
        kind: "content_gate",
        payload: { contentId: "content-1" },
        lane: "service",
        method: null,
        unitIndex: 1,
        dependsOn: [result[0]!.jobId],
        idempotencyKey: "pipeline-unit-1-idempotency",
        status: "queued",
        costEstimate: 0,
      }),
      expect.objectContaining({
        id: result[2]!.jobId,
        runId: RUN_ID,
        kind: "report_render",
        payload: { format: "md" },
        lane: "service",
        method: null,
        unitIndex: 2,
        dependsOn: [result[0]!.jobId, result[1]!.jobId],
        idempotencyKey: "pipeline-unit-2-idempotency",
        status: "queued",
        costEstimate: 1,
      }),
    ]);
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
    expect(creditMocks.getCreditsState).not.toHaveBeenCalled();
  });

  it("resumes a committed plan without duplicate jobs or billing", async () => {
    const frozen = plan();
    const fake = fakeDatabase({ storedPlan: frozen });

    const first = await enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen });
    const second = await enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen });

    expect(second).toEqual(first);
    expect(fake.jobRows).toHaveLength(3);
    expect(fake.insert).toHaveBeenCalledOnce();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a resumed child whose stored idempotency key differs from the frozen plan", async () => {
    const frozen = plan();
    const fake = fakeDatabase({
      storedPlan: frozen,
      initialJobs: [{
        id: "99999999-9999-4999-8999-000000000000",
        runId: RUN_ID,
        kind: "crawl",
        payload: { url: "https://example.ru/" },
        lane: "browser",
        method: "browser",
        unitIndex: 0,
        dependsOn: null,
        idempotencyKey: "pipeline-unit-0-wrong-key",
        status: "queued",
        costEstimate: 2,
      }],
    });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen }))
      .rejects.toThrow("different unit specification");
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects a resumed plan with duplicate stored child positions", async () => {
    const frozen = plan();
    const initialJobs = [
      storedChild(frozen, 0, "99999999-9999-4999-8999-000000000000"),
      storedChild(frozen, 0, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    ];
    const fake = fakeDatabase({ storedPlan: frozen, initialJobs });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen }))
      .rejects.toThrow("duplicate unit positions");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.jobRows).toEqual(initialJobs);
  });

  it("rejects a resumed plan with a stored child outside the frozen positions", async () => {
    const frozen = plan();
    const initialJobs = [
      storedChild(frozen, 0, "99999999-9999-4999-8999-000000000000"),
      { ...storedChild(frozen, 0, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), unitIndex: frozen.units.length },
    ];
    const fake = fakeDatabase({ storedPlan: frozen, initialJobs });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen }))
      .rejects.toThrow("unexpected unit positions");
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.jobRows).toEqual(initialJobs);
  });

  it("rolls back every unit when the atomic insert fails", async () => {
    const frozen = plan();
    const fake = fakeDatabase({ storedPlan: frozen, failInsert: true });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen })).rejects.toThrow("plan insert failed");
    expect(fake.jobRows).toEqual([]);
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rolls back the first committed chunk when the second chunk insert fails", async () => {
    const frozen = chunkedPlan();
    const fake = fakeDatabase({ storedPlan: frozen, failInsertAt: 2 });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen })).rejects.toThrow("plan insert failed");
    expect(fake.insert).toHaveBeenCalledTimes(2);
    expect(fake.jobRows).toEqual([]);
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
  });

  it("rejects a supplied plan that differs from the run snapshot", async () => {
    const fake = fakeDatabase();
    const changed = { ...plan(), titleRu: "Другой план" };

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: changed })).rejects.toThrow("does not match run");
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects a plan whose project differs from the owning run", async () => {
    const fake = fakeDatabase();
    const changed = { ...plan(), context: { projectId: null } };

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: changed })).rejects.toThrow("project");
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it.each(["done", "partial", "failed", "cancelled"] as const)("rejects enqueue into a %s run", async (status) => {
    const frozen = plan();
    const fake = fakeDatabase({ storedPlan: frozen, status });

    await expect(enqueuePipelinePlan(fake.db, { runId: RUN_ID, plan: frozen })).rejects.toThrow("terminal");
    expect(fake.insert).not.toHaveBeenCalled();
  });
});
