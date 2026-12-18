import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import type * as CreditsModule from "./credits";
import { jobs } from "../schema";
import { failDependentJobs, finalizeUnit } from "./runs";

const creditMocks = vi.hoisted(() => ({ settleUnitCredits: vi.fn() }));

vi.mock("./credits", async (importOriginal) => ({
  ...await importOriginal<typeof CreditsModule>(),
  settleUnitCredits: creditMocks.settleUnitCredits,
}));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const ROOT_ID = "33333333-3333-4333-8333-333333333333";
const DIRECT_ID = "44444444-4444-4444-8444-444444444444";
const TRANSITIVE_ID = "55555555-5555-4555-8555-555555555555";
const UNRELATED_ID = "66666666-6666-4666-8666-666666666666";
const TERMINAL_ID = "77777777-7777-4777-8777-777777777777";
const FOREIGN_RUN_ID = "88888888-8888-4888-8888-888888888888";
const FOREIGN_ID = "99999999-9999-4999-8999-999999999999";
const CREDIT_DATE = "2026-11-27";

type Row = Record<string, unknown>;
type FakeDatabase = ReturnType<typeof fakeDatabase>;

function fakeDatabase(options: {
  runVisible?: boolean;
  rootStatus?: "running" | "dead";
  rootCreditsSettled?: boolean;
  rootAttempts?: number;
  rootMaxAttempts?: number;
  rootErrorClass?: "timeout" | "validation";
} = {}) {
  const run: Row = {
    id: RUN_ID,
    initiatedBy: USER_ID,
    creditDate: CREDIT_DATE,
    status: "running",
    manifest: { creditDate: CREDIT_DATE },
    projectId: null,
    finishedAt: null,
  };
  const jobRows: Row[] = [
    {
      id: ROOT_ID,
      runId: RUN_ID,
      kind: "audit",
      payload: {},
      lane: "service",
      method: null,
      unitIndex: null,
      status: options.rootStatus ?? "dead",
      attempts: options.rootAttempts ?? 3,
      maxAttempts: options.rootMaxAttempts ?? 3,
      errorClass: options.rootErrorClass ?? "timeout",
      dependsOn: null,
      costEstimate: 2,
      creditsSettled: options.rootCreditsSettled ?? true,
      lockedBy: "worker-root",
      completeness: null,
    },
    {
      id: DIRECT_ID,
      runId: RUN_ID,
      status: "queued",
      dependsOn: [ROOT_ID],
      costEstimate: 3,
      creditsSettled: false,
      lockedBy: "worker-direct",
      lockedAt: new Date("2026-11-27T10:00:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:01:00.000Z"),
    },
    {
      id: TRANSITIVE_ID,
      runId: RUN_ID,
      status: "paused",
      dependsOn: [DIRECT_ID],
      costEstimate: 1,
      creditsSettled: false,
      lockedBy: "worker-transitive",
      lockedAt: new Date("2026-11-27T10:02:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:03:00.000Z"),
    },
    { id: UNRELATED_ID, runId: RUN_ID, status: "done", dependsOn: null, costEstimate: 0, creditsSettled: true },
    {
      id: TERMINAL_ID,
      runId: RUN_ID,
      status: "dead",
      dependsOn: [TRANSITIVE_ID],
      costEstimate: 5,
      creditsSettled: false,
      lockedBy: "worker-terminal",
    },
    {
      id: FOREIGN_ID,
      runId: FOREIGN_RUN_ID,
      status: "queued",
      dependsOn: [TRANSITIVE_ID],
      costEstimate: 7,
      creditsSettled: false,
      lockedBy: "worker-foreign",
    },
  ];
  const events: string[] = [];
  const queries: Array<{ sql: string; params: unknown[]; transactionId: number }> = [];
  const dialect = new PgDialect();
  const transactionIds = new WeakMap<object, number>();
  let nextTransactionId = 0;

  function dependentClosure(runId: string, failedJobId: string): Row[] {
    const found = new Set<string>();
    const queue = [failedJobId];
    while (queue.length > 0) {
      const parent = queue.shift()!;
      for (const job of jobRows) {
        if (job.runId !== runId || job.id === failedJobId) continue;
        const dependencies = Array.isArray(job.dependsOn) ? job.dependsOn as string[] : [];
        if (dependencies.includes(parent) && !found.has(String(job.id))) {
          found.add(String(job.id));
          queue.push(String(job.id));
        }
      }
    }
    return jobRows
      .filter((job) => found.has(String(job.id)))
      .filter((job) => job.runId === runId && ["queued", "paused", "running"].includes(String(job.status)))
      .map((job) => ({
        id: job.id,
        costEstimate: job.costEstimate,
        creditsSettled: job.creditsSettled,
      }));
  }

  function selectList(normalized: string): string {
    const start = normalized.indexOf("SELECT") + "SELECT".length;
    const end = normalized.indexOf(" FROM ", start);
    if (start < "SELECT".length || end < 0) {
      throw new Error(`Unable to read SELECT projection: ${normalized}`);
    }
    return normalized.slice(start, end);
  }

  function projectRun(normalized: string): Row {
    const projection = selectList(normalized);
    const projected: Row = {};
    if (/\br\.id\b/.test(projection) || /(^|,)\s*id\s*(,|$)/.test(projection)) projected.id = run.id;
    if (projection.includes('initiated_by AS "initiatedBy"')) projected.initiatedBy = run.initiatedBy;
    if (projection.includes('AS "creditDate"')) projected.creditDate = run.creditDate;
    if (/\bstatus\b/.test(projection)) projected.status = run.status;
    if (/\bmanifest\b/.test(projection)) projected.manifest = run.manifest;
    if (projection.includes('project_id AS "projectId"')) projected.projectId = run.projectId;
    return projected;
  }

  function projectRoot(normalized: string): Row {
    const root = jobRows.find((job) => job.id === ROOT_ID)!;
    const projection = selectList(normalized);
    const projected: Row = {};
    const columns: Array<[string, string]> = [
      ["kind", "kind"],
      ["payload", "payload"],
      ["lane", "lane"],
      ["method", "method"],
      ["attempts", "attempts"],
      ["maxAttempts", 'max_attempts AS "maxAttempts"'],
      ["costEstimate", 'cost_estimate AS "costEstimate"'],
      ["errorClass", 'error_class AS "errorClass"'],
      ["lockedBy", 'locked_by AS "lockedBy"'],
      ["status", "status"],
      ["creditsSettled", 'credits_settled AS "creditsSettled"'],
      ["completeness", "completeness"],
    ];
    if (/(^|,)\s*id\s*(,|$)/.test(projection)) projected.id = root.id;
    if (projection.includes('run_id AS "runId"')) projected.runId = root.runId;
    if (projection.includes('unit_index AS "unitIndex"')) projected.unitIndex = root.unitIndex;
    for (const [key, marker] of columns) {
      if (marker.includes(" AS ") ? projection.includes(marker) : new RegExp(`\\b${marker}\\b`).test(projection)) {
        projected[key] = root[key];
      }
    }
    return projected;
  }

  async function execute(query: SQL, transactionId: number | null): Promise<{ rows: Row[] }> {
    if (transactionId === null) throw new Error("Query executed outside a physical transaction");
    const { sql: text, params } = dialect.sqlToQuery(query);
    const normalized = text.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, params, transactionId });

    if (normalized.includes("JOIN jobs") && normalized.includes("FOR UPDATE OF r")) {
      events.push("lock-owner-run");
      if (options.runVisible === false || params[0] !== ROOT_ID) return { rows: [] };
      return { rows: [projectRun(normalized)] };
    }
    if (normalized.includes("SELECT id FROM runs") && normalized.includes("FOR UPDATE")) {
      events.push("lock-run");
      return { rows: !options.runVisible && params[0] !== RUN_ID ? [] : [{ id: RUN_ID }] };
    }
    if (normalized.includes("FROM runs") && normalized.includes("FOR UPDATE")) {
      events.push("lock-run");
      if (options.runVisible === false || params[0] !== RUN_ID) return { rows: [] };
      return { rows: [projectRun(normalized)] };
    }
    if (normalized.includes("FROM jobs WHERE id =") && normalized.includes("FOR UPDATE")) {
      events.push("lock-job");
      if (params[0] !== ROOT_ID || params[1] !== RUN_ID) return { rows: [] };
      return { rows: [projectRoot(normalized)] };
    }
    if (normalized.startsWith("WITH RECURSIVE") && normalized.includes("dependents")) {
      events.push("select-dependents");
      const expected = [RUN_ID, ROOT_ID, ROOT_ID, RUN_ID, ROOT_ID];
      if (JSON.stringify(params) !== JSON.stringify(expected)) return { rows: [] };
      return { rows: dependentClosure(String(params[0]), String(params[1])) };
    }
    if (normalized.startsWith("UPDATE jobs") && normalized.includes("credits_settled = true")) {
      events.push("mark-settled");
      if (!normalized.includes("WHERE id =") || !normalized.includes("credits_settled = false")) {
        throw new Error("Settlement marker lost its fenced predicate");
      }
      const target = jobRows.find((job) => job.id === params[0]);
      if (!target) throw new Error(`Unexpected settlement target: ${JSON.stringify(params)}`);
      target.creditsSettled = true;
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE jobs")) {
      events.push("fail-dependent");
      if (!normalized.includes("WHERE id =")) throw new Error("Dependent update lost its bound predicate");
      const target = jobRows.find((job) => job.id === params[0]);
      if (!target) throw new Error(`Unexpected dependent update target: ${JSON.stringify(params)}`);
      if (normalized.includes("status = 'failed'")) target.status = "failed";
      if (normalized.includes("error_class = 'dependency_failed'")) target.errorClass = "dependency_failed";
      if (normalized.includes("last_error =")) target.lastError = "Зависимая задача завершилась с ошибкой";
      if (normalized.includes("locked_by = NULL")) target.lockedBy = null;
      if (normalized.includes("locked_at = NULL")) target.lockedAt = null;
      if (normalized.includes("heartbeat_at = NULL")) target.heartbeatAt = null;
      if (normalized.includes("cancel_requested = true")) target.cancelRequested = true;
      if (normalized.includes("updated_at = now()")) target.updatedAt = new Date("2026-11-27T10:04:00.000Z");
      return { rows: [] };
    }
    if (normalized.includes("count(*) FILTER")) {
      events.push("count-jobs");
      if (params[0] !== RUN_ID) return { rows: [] };
      const count = (statuses: string[]): string => String(
        jobRows.filter((job) => job.runId === RUN_ID && statuses.includes(String(job.status))).length,
      );
      return { rows: [{
        running: count(["running"]),
        paused: count(["paused"]),
        queued: count(["queued"]),
        done: count(["done"]),
        failed: count(["failed", "dead"]),
        cancelled: count(["cancelled"]),
        total: String(jobRows.filter((job) => job.runId === RUN_ID).length),
      }] };
    }
    if (normalized.startsWith("UPDATE runs")) {
      events.push("update-run");
      if (params[2] !== RUN_ID) throw new Error(`Unexpected run update target: ${JSON.stringify(params)}`);
      run.status = params[0];
      run.finishedAt = params[1] ? new Date("2026-11-27T00:00:00.000Z") : null;
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in dependent fake: ${normalized}`);
  }

  function snapshot(): { run: Row; jobs: Row[] } {
    return { run: structuredClone(run), jobs: structuredClone(jobRows) };
  }

  function restore(value: { run: Row; jobs: Row[] }): void {
    Object.assign(run, value.run);
    jobRows.splice(0, jobRows.length, ...value.jobs);
  }

  async function runPhysicalTransaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
    const transactionId = ++nextTransactionId;
    const tx = createHandle(transactionId);
    const before = snapshot();
    events.push(`transaction:start:${transactionId}`);
    try {
      const result = await operation(tx);
      events.push(`transaction:commit:${transactionId}`);
      return result;
    } catch (error) {
      restore(before);
      events.push(`transaction:rollback:${transactionId}`);
      throw error;
    }
  }

  async function runSavepoint<T>(transactionId: number, operation: (tx: Database) => Promise<T>): Promise<T> {
    const tx = createHandle(transactionId);
    const before = snapshot();
    events.push(`savepoint:start:${transactionId}`);
    try {
      const result = await operation(tx);
      events.push(`savepoint:commit:${transactionId}`);
      return result;
    } catch (error) {
      restore(before);
      events.push(`savepoint:rollback:${transactionId}`);
      throw error;
    }
  }

  function createHandle(transactionId: number | null): Database {
    let mode: "update" | null = null;
    let table = "";
    let condition: SQL | undefined;
    let updateValues: Row | undefined;

    function applyUpdate(): Row[] {
      if (transactionId === null) throw new Error("Update executed outside a physical transaction");
      if (mode !== "update" || table !== getTableName(jobs) || !condition || !updateValues) {
        throw new Error("Unexpected Drizzle update in dependent fake");
      }
      const query = dialect.sqlToQuery(condition);
      queries.push({ sql: `UPDATE jobs WHERE ${query.sql}`, params: query.params, transactionId });
      if (query.params[0] !== ROOT_ID) throw new Error(`Unexpected job update target: ${JSON.stringify(query.params)}`);
      events.push("finalize-root");
      const root = jobRows.find((job) => job.id === ROOT_ID)!;
      Object.assign(root, updateValues);
      return [{ ...root }];
    }

    const handle = {
      execute: (query: SQL) => execute(query, transactionId),
      update(value: Parameters<Database["update"]>[0]) {
        mode = "update";
        table = getTableName(value as Parameters<typeof getTableName>[0]);
        return handle;
      },
      set(values: Row) {
        updateValues = values;
        return handle;
      },
      where(value: SQL) {
        condition = value;
        return handle;
      },
      returning() {
        return Promise.resolve().then(applyUpdate);
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return Promise.resolve().then(applyUpdate).then(onfulfilled, onrejected);
      },
      async transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
        return transactionId === null
          ? runPhysicalTransaction(operation)
          : runSavepoint(transactionId, operation);
      },
    };
    if (transactionId !== null) transactionIds.set(handle, transactionId);
    return handle as unknown as Database;
  }

  const db = createHandle(null);
  return {
    db,
    run,
    jobs: jobRows,
    events,
    queries,
    transactionIdFor(handle: Database): number | null {
      return transactionIds.get(handle as object) ?? null;
    },
  };
}

function expectSettlements(fake: FakeDatabase, expected: Row[]): void {
  expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(expected.length);
  expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual(
    expected.map(() => 1),
  );
  expect(creditMocks.settleUnitCredits.mock.calls.map(([, input]) => input)).toEqual(
    expect.arrayContaining(expected),
  );
}

function recordSettlements(fake: FakeDatabase): void {
  creditMocks.settleUnitCredits.mockImplementation(async (_db: Database, input: { unitCost: number }) => {
    fake.events.push(`settle:${input.unitCost}`);
  });
}

function expectDependentQuery(fake: FakeDatabase): void {
  const query = fake.queries.find((item) => item.sql.startsWith("WITH RECURSIVE"));
  expect(query).toBeDefined();
  expect(query!.params).toEqual([RUN_ID, ROOT_ID, ROOT_ID, RUN_ID, ROOT_ID]);
  expect(query!.sql).toBe(
    'WITH RECURSIVE dependents(id) AS ( SELECT j.id::text FROM jobs j WHERE j.run_id = $1 AND j.id <> $2 AND j.depends_on @> jsonb_build_array($3::text) UNION SELECT j.id::text FROM jobs j JOIN dependents d ON j.depends_on @> jsonb_build_array(d.id) WHERE j.run_id = $4 AND j.id <> $5 ) SELECT j.id, j.cost_estimate AS "costEstimate", j.credits_settled AS "creditsSettled" FROM jobs j JOIN dependents d ON d.id::uuid = j.id WHERE j.status IN (\'queued\', \'paused\', \'running\') ORDER BY j.created_at, j.id FOR UPDATE OF j',
  );
}

function expectCascadeOrder(fake: FakeDatabase): void {
  const ownerLock = fake.events.indexOf("lock-owner-run");
  const rootLock = fake.events.indexOf("lock-job");
  const cascade = fake.events.indexOf("select-dependents");
  const firstSettlement = fake.events.findIndex((event) => event.startsWith("settle:"));
  const rootUpdate = fake.events.indexOf("finalize-root");
  const commit = fake.events.indexOf("transaction:commit:1");
  expect(ownerLock).toBeGreaterThanOrEqual(0);
  expect(rootLock).toBeGreaterThan(ownerLock);
  expect(cascade).toBeGreaterThan(rootLock);
  expect(firstSettlement).toBeGreaterThan(cascade);
  expect(rootUpdate).toBeGreaterThanOrEqual(0);
  expect(commit).toBeGreaterThan(cascade);
  expect(commit).toBeGreaterThan(rootUpdate);
  expect(fake.events.filter((event) => event === "transaction:start:1")).toHaveLength(1);
  expect(fake.events.filter((event) => event === "transaction:commit:1")).toHaveLength(1);
  expect(fake.events).not.toContain("transaction:rollback:1");
  expect(fake.queries.every((query) => query.transactionId === 1)).toBe(true);

  const ownerQuery = fake.queries.find((query) => query.sql.includes("JOIN jobs") && query.sql.includes("FOR UPDATE OF r"));
  const rootQuery = fake.queries.find((query) => query.sql.includes("FROM jobs WHERE id =") && query.sql.includes("FOR UPDATE"));
  expect(ownerQuery?.params).toEqual([ROOT_ID]);
  expect(rootQuery?.params).toEqual([ROOT_ID, RUN_ID]);
  expectDependentQuery(fake);
}

beforeEach(() => {
  creditMocks.settleUnitCredits.mockReset();
  creditMocks.settleUnitCredits.mockResolvedValue(undefined);
});

describe("failDependentJobs", () => {
  it("fails the transitive dependency closure and settles each unit once at zero spend", async () => {
    const fake = fakeDatabase();

    const failed = await failDependentJobs(fake.db, RUN_ID, ROOT_ID);

    expect(failed).toEqual([DIRECT_ID, TRANSITIVE_ID]);
    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: true,
    });
    expect(fake.jobs.find((job) => job.id === TRANSITIVE_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: true,
    });
    expect(fake.jobs.find((job) => job.id === UNRELATED_ID)).toMatchObject({ status: "done" });
    expect(fake.jobs.find((job) => job.id === TERMINAL_ID)).toMatchObject({
      status: "dead",
      creditsSettled: false,
      lockedBy: "worker-terminal",
    });
    expect(fake.jobs.find((job) => job.id === FOREIGN_ID)).toMatchObject({
      runId: FOREIGN_RUN_ID,
      status: "queued",
      creditsSettled: false,
      lockedBy: "worker-foreign",
    });
    expectSettlements(fake, [
      { userId: USER_ID, runId: RUN_ID, unitCost: 3, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 1, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
    ]);
    expectDependentQuery(fake);

    const dependentUpdates = fake.queries.filter((query) =>
      query.sql.startsWith("UPDATE jobs") && query.sql.includes("SET status = 'failed'"),
    );
    expect(dependentUpdates).toHaveLength(2);
    for (const update of dependentUpdates) {
      for (const clause of [
        "locked_by = NULL",
        "locked_at = NULL",
        "heartbeat_at = NULL",
        "cancel_requested = true",
        "WHERE id =",
      ]) {
        expect(update.sql).toContain(clause);
      }
    }
    expect(fake.events[0]).toBe("transaction:start:1");
    expect(fake.events[1]).toBe("lock-run");
    expect(fake.queries.every((query) => query.transactionId === 1)).toBe(true);
    expect(fake.run.status).toBe("partial");
  });

  it("rejects an invisible owning run before mutating dependent jobs", async () => {
    const fake = fakeDatabase({ runVisible: false });

    await expect(failDependentJobs(fake.db, RUN_ID, ROOT_ID)).rejects.toThrow("Run not found");

    expect(fake.jobs.find((job) => job.id === DIRECT_ID)?.status).toBe("queued");
    expect(fake.events).toEqual(["transaction:start:1", "lock-run", "transaction:rollback:1"]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });
});

describe("finalizeUnit dependency cascade", () => {
  it("fails transitive dependents in the same physical transaction as a dead root", async () => {
    const fake = fakeDatabase({ rootStatus: "dead", rootCreditsSettled: false });
    recordSettlements(fake);

    const result = await finalizeUnit(fake.db, {
      jobId: ROOT_ID,
      status: "failed",
      errorClass: "timeout",
    });

    expect(result).toEqual({
      terminal: true,
      retried: false,
      status: "dead",
      completeness: 0.5,
      spend: 1,
      refund: 1,
    });
    expect(fake.jobs.find((job) => job.id === ROOT_ID)).toMatchObject({
      status: "dead",
      creditsSettled: true,
      lockedBy: null,
    });
    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    });
    expect(fake.jobs.find((job) => job.id === TRANSITIVE_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
    });
    expectSettlements(fake, [
      { userId: USER_ID, runId: RUN_ID, unitCost: 2, spend: 1, date: CREDIT_DATE, reason: "timeout" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 3, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 1, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
    ]);
    expectCascadeOrder(fake);
    expect(fake.run.status).toBe("partial");
  });

  it("also cascades a non-retryable failed root before its attempts are exhausted", async () => {
    const fake = fakeDatabase({
      rootStatus: "running",
      rootCreditsSettled: false,
      rootAttempts: 2,
      rootMaxAttempts: 3,
      rootErrorClass: "validation",
    });
    recordSettlements(fake);

    const result = await finalizeUnit(fake.db, {
      jobId: ROOT_ID,
      status: "failed",
      errorClass: "validation",
    });

    expect(result).toEqual({
      terminal: true,
      retried: false,
      status: "failed",
      completeness: 0,
      spend: 0,
      refund: 2,
    });
    expect(fake.jobs.find((job) => job.id === ROOT_ID)).toMatchObject({
      status: "failed",
      errorClass: "validation",
      creditsSettled: true,
      lockedBy: null,
    });
    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
    });
    expect(fake.jobs.find((job) => job.id === TRANSITIVE_ID)).toMatchObject({
      status: "failed",
      errorClass: "dependency_failed",
      creditsSettled: true,
    });
    expectSettlements(fake, [
      { userId: USER_ID, runId: RUN_ID, unitCost: 2, spend: 0, date: CREDIT_DATE, reason: "validation" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 3, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 1, spend: 0, date: CREDIT_DATE, reason: "dependency_failed" },
    ]);
    expectCascadeOrder(fake);
    expect(fake.run.status).toBe("partial");
  });

  it("rolls back the root and all dependents when cascade settlement fails", async () => {
    const fake = fakeDatabase({ rootStatus: "dead", rootCreditsSettled: false });
    creditMocks.settleUnitCredits.mockImplementation(async (_db, input) => {
      if (input.unitCost === 1) throw new Error("settlement failed");
    });

    await expect(finalizeUnit(fake.db, {
      jobId: ROOT_ID,
      status: "failed",
      errorClass: "timeout",
    })).rejects.toThrow("settlement failed");

    expect(fake.jobs.find((job) => job.id === ROOT_ID)).toMatchObject({
      status: "dead",
      creditsSettled: false,
      lockedBy: "worker-root",
    });
    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "queued",
      creditsSettled: false,
      lockedBy: "worker-direct",
    });
    expect(fake.jobs.find((job) => job.id === TRANSITIVE_ID)).toMatchObject({
      status: "paused",
      creditsSettled: false,
      lockedBy: "worker-transitive",
    });
    expect(fake.run.status).toBe("running");
    expect(fake.events).not.toContain("transaction:commit:1");
    expect(fake.events.filter((event) => event === "transaction:rollback:1")).toHaveLength(1);
    expect(fake.queries.every((query) => query.transactionId === 1)).toBe(true);
    expect(creditMocks.settleUnitCredits.mock.calls.every(([handle]) => fake.transactionIdFor(handle) === 1)).toBe(true);
  });
});
