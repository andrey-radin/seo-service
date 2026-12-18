import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import type * as CreditsModule from "./credits";
import { jobs } from "../schema";
import { discardJob } from "./queue";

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
type SettlementInput = {
  userId: string;
  runId: string;
  unitCost: number;
  spend: number;
  date: string;
  reason: string;
};

function fakeDatabase(options: {
  rootStatus?: "queued" | "paused";
  directCreditsSettled?: boolean;
} = {}) {
  const run: Row = {
    id: RUN_ID,
    status: "running",
    initiatedBy: USER_ID,
    creditDate: CREDIT_DATE,
    manifest: { creditDate: CREDIT_DATE },
    projectId: null,
    finishedAt: null,
  };
  const jobRows: Row[] = [
    {
      id: ROOT_ID,
      runId: RUN_ID,
      kind: "checks",
      payload: {},
      lane: "service",
      method: null,
      unitIndex: null,
      status: options.rootStatus ?? "queued",
      attempts: 0,
      maxAttempts: 3,
      costEstimate: 2,
      creditsSettled: false,
      errorClass: null,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: false,
      completeness: null,
      dependsOn: null,
    },
    {
      id: DIRECT_ID,
      runId: RUN_ID,
      status: "queued",
      dependsOn: [ROOT_ID],
      costEstimate: 3,
      creditsSettled: options.directCreditsSettled ?? false,
      lockedBy: "worker-direct",
      lockedAt: new Date("2026-11-27T10:00:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:01:00.000Z"),
      cancelRequested: false,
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
      cancelRequested: false,
    },
    {
      id: UNRELATED_ID,
      runId: RUN_ID,
      status: "done",
      dependsOn: null,
      costEstimate: 0,
      creditsSettled: true,
    },
    {
      id: TERMINAL_ID,
      runId: RUN_ID,
      status: "done",
      dependsOn: [TRANSITIVE_ID],
      costEstimate: 5,
      creditsSettled: true,
    },
    {
      id: FOREIGN_ID,
      runId: FOREIGN_RUN_ID,
      status: "queued",
      dependsOn: [TRANSITIVE_ID],
      costEstimate: 7,
      creditsSettled: false,
      lockedBy: "worker-foreign",
      lockedAt: new Date("2026-11-27T10:04:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:05:00.000Z"),
    },
  ];
  const events: string[] = [];
  const queries: Array<{ sql: string; params: unknown[]; transactionId: number }> = [];
  const dialect = new PgDialect();
  const transactionIds = new WeakMap<object, number>();
  let nextTransactionId = 0;

  function finalSelectList(normalized: string): string {
    const start = normalized.lastIndexOf("SELECT") + "SELECT".length;
    const end = normalized.indexOf(" FROM ", start);
    if (start < "SELECT".length || end < 0) {
      throw new Error(`Unable to read final SELECT projection: ${normalized}`);
    }
    return normalized.slice(start, end);
  }

  function dependentClosure(runId: string, rootId: string, normalized: string): Row[] {
    const projection = finalSelectList(normalized);
    const found = new Set<string>();
    const pending = [rootId];
    while (pending.length > 0) {
      const parent = pending.shift()!;
      for (const job of jobRows) {
        if (job.id === rootId || job.runId !== runId) continue;
        const dependencies = Array.isArray(job.dependsOn) ? job.dependsOn as string[] : [];
        if (dependencies.includes(parent) && !found.has(String(job.id))) {
          found.add(String(job.id));
          pending.push(String(job.id));
        }
      }
    }
    return jobRows
      .filter((job) => found.has(String(job.id)))
      .filter((job) => job.runId === runId && ["queued", "paused"].includes(String(job.status)))
      .map((job) => {
        const projected: Row = {};
        if (/(^|,)\s*j\.id\s*(,|$)/.test(projection)) projected.id = job.id;
        if (projection.includes('j.cost_estimate AS "costEstimate"')) {
          projected.costEstimate = job.costEstimate;
        }
        if (projection.includes('j.credits_settled AS "creditsSettled"')) {
          projected.creditsSettled = job.creditsSettled;
        }
        return projected;
      });
  }

  function projectRun(normalized: string): Row {
    const projection = finalSelectList(normalized);
    const projected: Row = {};
    if (/(^|,)\s*r\.id\s*(,|$)/.test(projection)) projected.id = run.id;
    if (projection.includes('initiated_by AS "initiatedBy"')) projected.initiatedBy = run.initiatedBy;
    if (projection.includes('AS "creditDate"')) projected.creditDate = run.creditDate;
    if (/\bstatus\b/.test(projection)) projected.status = run.status;
    if (/\bmanifest\b/.test(projection)) projected.manifest = run.manifest;
    if (projection.includes('project_id AS "projectId"')) projected.projectId = run.projectId;
    return projected;
  }

  function projectRoot(normalized: string): Row {
    const root = jobRows.find((job) => job.id === ROOT_ID)!;
    const projection = finalSelectList(normalized);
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
      return { rows: params[0] === ROOT_ID ? [projectRun(normalized)] : [] };
    }
    if (normalized.includes("SELECT id FROM runs") && normalized.includes("FOR UPDATE")) {
      events.push("lock-run");
      return { rows: params[0] === RUN_ID ? [{ id: RUN_ID }] : [] };
    }
    if (normalized.includes("FROM jobs WHERE id =") && normalized.includes("FOR UPDATE")) {
      events.push("lock-root-job");
      if (params[0] !== ROOT_ID || params[1] !== RUN_ID) return { rows: [] };
      return { rows: [projectRoot(normalized)] };
    }
    if (normalized.startsWith("WITH RECURSIVE") && normalized.includes("dependents")) {
      events.push("select-dependents");
      const expected = [RUN_ID, ROOT_ID, ROOT_ID, RUN_ID, ROOT_ID];
      if (JSON.stringify(params) !== JSON.stringify(expected)) return { rows: [] };
      return { rows: dependentClosure(String(params[0]), String(params[1]), normalized) };
    }
    if (normalized.startsWith("UPDATE jobs") && normalized.includes("credits_settled = true")) {
      if (!normalized.includes("WHERE id =") || !normalized.includes("credits_settled = false")) {
        throw new Error("Settlement marker lost its fenced predicate");
      }
      const target = jobRows.find((job) => job.id === params[0]);
      if (!target) throw new Error(`Unexpected settlement target: ${JSON.stringify(params)}`);
      events.push(`mark-settled:${String(target.id)}`);
      if (target.creditsSettled === false) target.creditsSettled = true;
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE jobs")) {
      if (!normalized.includes("WHERE id =")) throw new Error("Dependent update lost its bound predicate");
      const target = jobRows.find((job) => job.id === params[0]);
      if (!target) throw new Error(`Unexpected dependent update target: ${JSON.stringify(params)}`);
      events.push(`cancel-dependent:${String(target.id)}`);
      if (normalized.includes("status = 'cancelled'")) target.status = "cancelled";
      if (normalized.includes("error_class = 'cancelled'")) target.errorClass = "cancelled";
      if (normalized.includes("last_error =")) target.lastError = "Запуск отменён";
      if (normalized.includes("locked_by = NULL")) target.lockedBy = null;
      if (normalized.includes("locked_at = NULL")) target.lockedAt = null;
      if (normalized.includes("heartbeat_at = NULL")) target.heartbeatAt = null;
      if (normalized.includes("cancel_requested = true")) target.cancelRequested = true;
      if (normalized.includes("updated_at = now()")) target.updatedAt = new Date("2026-11-27T10:06:00.000Z");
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
      run.finishedAt = params[1] ? new Date("2026-11-27T10:07:00.000Z") : null;
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in discard fake: ${normalized}`);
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
      async returning() {
        if (transactionId === null) throw new Error("Update executed outside a physical transaction");
        if (mode !== "update" || table !== getTableName(jobs) || !condition || !updateValues) {
          throw new Error("Unexpected Drizzle update in discard fake");
        }
        const query = dialect.sqlToQuery(condition);
        queries.push({ sql: `UPDATE jobs WHERE ${query.sql}`, params: query.params, transactionId });
        const root = jobRows.find((job) => job.id === ROOT_ID)!;
        if (query.params[0] !== ROOT_ID || !query.params.slice(1).includes(root.status)) return [];
        events.push("cancel-root");
        Object.assign(root, updateValues);
        return [{ id: ROOT_ID }];
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return Promise.resolve(undefined).then(onfulfilled, onrejected);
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

function expectSettlements(fake: FakeDatabase, expected: SettlementInput[]): void {
  expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(expected.length);
  expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) =>
    fake.transactionIdFor(handle as Database)
  )).toEqual(expected.map(() => 1));
  expect(creditMocks.settleUnitCredits.mock.calls.map(([, input]) => input)).toEqual(
    expect.arrayContaining(expected),
  );
}

function expectCascadeContract(fake: FakeDatabase): void {
  const ownerQuery = fake.queries.find((query) =>
    query.sql.includes("JOIN jobs") && query.sql.includes("FOR UPDATE OF r")
  );
  const rootQuery = fake.queries.find((query) =>
    query.sql.includes("FROM jobs WHERE id =") && query.sql.includes("FOR UPDATE")
  );
  const dependentQuery = fake.queries.find((query) => query.sql.startsWith("WITH RECURSIVE"));
  const countQuery = fake.queries.find((query) => query.sql.includes("count(*) FILTER"));
  const runUpdate = fake.queries.find((query) => query.sql.startsWith("UPDATE runs"));

  expect(ownerQuery?.params).toEqual([ROOT_ID]);
  expect(rootQuery?.params).toEqual([ROOT_ID, RUN_ID]);
  expect(dependentQuery).toBeDefined();
  expect(dependentQuery!.params).toEqual([RUN_ID, ROOT_ID, ROOT_ID, RUN_ID, ROOT_ID]);
  expect(dependentQuery!.sql).toBe(
    `WITH RECURSIVE dependents(id) AS ( SELECT j.id::text FROM jobs j WHERE j.run_id = $1 AND j.id <> $2 AND j.depends_on @> jsonb_build_array($3::text) UNION SELECT j.id::text FROM jobs j JOIN dependents d ON j.depends_on @> jsonb_build_array(d.id) WHERE j.run_id = $4 AND j.id <> $5 ) SELECT j.id, j.cost_estimate AS "costEstimate", j.credits_settled AS "creditsSettled" FROM jobs j JOIN dependents d ON d.id::uuid = j.id WHERE j.status IN ('queued', 'paused') ORDER BY j.created_at, j.id FOR UPDATE OF j`,
  );
  expect(countQuery?.params).toEqual([RUN_ID]);
  expect(runUpdate?.params).toEqual(["partial", true, RUN_ID]);

  const dependentUpdates = fake.queries.filter((query) =>
    query.sql.startsWith("UPDATE jobs") && query.sql.includes("SET status = 'cancelled'")
  );
  expect(dependentUpdates).toHaveLength(2);
  expect(dependentUpdates.map((query) => query.params[0])).toEqual(
    expect.arrayContaining([DIRECT_ID, TRANSITIVE_ID]),
  );
  for (const update of dependentUpdates) {
    for (const clause of [
      "error_class = 'cancelled'",
      "locked_by = NULL",
      "locked_at = NULL",
      "heartbeat_at = NULL",
      "cancel_requested = true",
      "WHERE id =",
    ]) {
      expect(update.sql).toContain(clause);
    }
  }

  const ownerLock = fake.events.indexOf("lock-owner-run");
  const rootLock = fake.events.indexOf("lock-root-job");
  const rootUpdate = fake.events.indexOf("cancel-root");
  const cascade = fake.events.indexOf("select-dependents");
  const updateRun = fake.events.indexOf("update-run");
  const commit = fake.events.indexOf("transaction:commit:1");
  expect(fake.events[0]).toBe("transaction:start:1");
  expect(ownerLock).toBeGreaterThan(0);
  expect(rootLock).toBeGreaterThan(ownerLock);
  expect(rootUpdate).toBeGreaterThan(rootLock);
  expect(cascade).toBeGreaterThan(rootUpdate);
  expect(updateRun).toBeGreaterThan(cascade);
  expect(commit).toBeGreaterThan(updateRun);
  expect(fake.events.filter((event) => event === "transaction:start:1")).toHaveLength(1);
  expect(fake.events.filter((event) => event === "transaction:commit:1")).toHaveLength(1);
  expect(fake.events).not.toContain("transaction:rollback:1");
  expect(fake.queries.every((query) => query.transactionId === 1)).toBe(true);
}

beforeEach(() => {
  creditMocks.settleUnitCredits.mockReset();
  creditMocks.settleUnitCredits.mockResolvedValue(undefined);
});

describe("discardJob dependency cleanup", () => {
  it.each(["queued", "paused"] as const)(
    "cancels and refunds the transitive dependent closure of a %s root in one physical transaction",
    async (rootStatus) => {
      const fake = fakeDatabase({ rootStatus });
      creditMocks.settleUnitCredits.mockImplementation(async (_db: Database, input: SettlementInput) => {
        fake.events.push(`settle:${input.unitCost}`);
      });

      await expect(discardJob(fake.db, ROOT_ID)).resolves.toBe(true);

      for (const id of [ROOT_ID, DIRECT_ID, TRANSITIVE_ID]) {
        expect(fake.jobs.find((job) => job.id === id)).toMatchObject({
          status: "cancelled",
          errorClass: "cancelled",
          creditsSettled: true,
          lockedBy: null,
          lockedAt: null,
          heartbeatAt: null,
          cancelRequested: true,
        });
      }
      expect(fake.jobs.find((job) => job.id === UNRELATED_ID)).toMatchObject({ status: "done" });
      expect(fake.jobs.find((job) => job.id === TERMINAL_ID)).toMatchObject({
        status: "done",
        creditsSettled: true,
      });
      expect(fake.jobs.find((job) => job.id === FOREIGN_ID)).toMatchObject({
        runId: FOREIGN_RUN_ID,
        status: "queued",
        creditsSettled: false,
        lockedBy: "worker-foreign",
      });
      expect(fake.run.status).toBe("partial");
      expectSettlements(fake, [
        { userId: USER_ID, runId: RUN_ID, unitCost: 2, spend: 0, date: CREDIT_DATE, reason: "cancelled" },
        { userId: USER_ID, runId: RUN_ID, unitCost: 3, spend: 0, date: CREDIT_DATE, reason: "cancelled" },
        { userId: USER_ID, runId: RUN_ID, unitCost: 1, spend: 0, date: CREDIT_DATE, reason: "cancelled" },
      ]);
      expectCascadeContract(fake);

      const markers = fake.queries.filter((query) =>
        query.sql.startsWith("UPDATE jobs") && query.sql.includes("credits_settled = true")
      );
      expect(markers.map((query) => query.params[0])).toEqual(
        expect.arrayContaining([ROOT_ID, DIRECT_ID, TRANSITIVE_ID]),
      );
      for (const marker of markers) {
        expect(marker.sql).toContain("credits_settled = false");
        expect(marker.transactionId).toBe(1);
      }
    },
  );

  it("cancels an already-settled dependent without settling it twice", async () => {
    const fake = fakeDatabase({ directCreditsSettled: true });

    await expect(discardJob(fake.db, ROOT_ID)).resolves.toBe(true);

    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "cancelled",
      creditsSettled: true,
      lockedBy: null,
      lockedAt: null,
      heartbeatAt: null,
      cancelRequested: true,
    });
    expectSettlements(fake, [
      { userId: USER_ID, runId: RUN_ID, unitCost: 2, spend: 0, date: CREDIT_DATE, reason: "cancelled" },
      { userId: USER_ID, runId: RUN_ID, unitCost: 1, spend: 0, date: CREDIT_DATE, reason: "cancelled" },
    ]);
    expectCascadeContract(fake);
    const markers = fake.queries.filter((query) =>
      query.sql.startsWith("UPDATE jobs") && query.sql.includes("credits_settled = true")
    );
    expect(markers.map((query) => query.params[0])).toEqual(
      expect.arrayContaining([ROOT_ID, TRANSITIVE_ID]),
    );
    expect(markers.map((query) => query.params[0])).not.toContain(DIRECT_ID);
  });

  it("rolls back the root, dependents, leases and run status when transitive settlement fails", async () => {
    const fake = fakeDatabase();
    creditMocks.settleUnitCredits.mockImplementation(async (_db: Database, input: SettlementInput) => {
      fake.events.push(`settle:${input.unitCost}`);
      if (input.unitCost === 1) throw new Error("settlement failed");
    });

    await expect(discardJob(fake.db, ROOT_ID)).rejects.toThrow("settlement failed");

    expect(fake.jobs.find((job) => job.id === ROOT_ID)).toMatchObject({
      status: "queued",
      creditsSettled: false,
      cancelRequested: false,
    });
    expect(fake.jobs.find((job) => job.id === DIRECT_ID)).toMatchObject({
      status: "queued",
      creditsSettled: false,
      lockedBy: "worker-direct",
      lockedAt: new Date("2026-11-27T10:00:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:01:00.000Z"),
      cancelRequested: false,
    });
    expect(fake.jobs.find((job) => job.id === TRANSITIVE_ID)).toMatchObject({
      status: "paused",
      creditsSettled: false,
      lockedBy: "worker-transitive",
      lockedAt: new Date("2026-11-27T10:02:00.000Z"),
      heartbeatAt: new Date("2026-11-27T10:03:00.000Z"),
      cancelRequested: false,
    });
    expect(fake.run.status).toBe("running");
    expect(fake.events).toContain("settle:1");
    expect(fake.events).not.toContain("transaction:commit:1");
    expect(fake.events.filter((event) => event === "transaction:rollback:1")).toHaveLength(1);
    expect(fake.queries.every((query) => query.transactionId === 1)).toBe(true);
    expect(creditMocks.settleUnitCredits.mock.calls.every(([handle]) =>
      fake.transactionIdFor(handle as Database) === 1
    )).toBe(true);
  });
});
