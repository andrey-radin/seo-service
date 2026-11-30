import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FrozenPipelinePlan } from "@seo/shared";
import type { Database } from "../client";
import type * as CreditsModule from "./credits";
import { jobs } from "../schema";
import { requestRunCancel } from "./runs";
import { discardJob, retryDeadJob } from "./queue";

const creditMocks = vi.hoisted(() => ({
  settleUnitCredits: vi.fn(),
  releaseRunReserve: vi.fn(),
  getCreditsState: vi.fn(),
  reserveCredits: vi.fn(),
}));

vi.mock("./credits", async (importOriginal) => ({
  ...await importOriginal<typeof CreditsModule>(),
  settleUnitCredits: creditMocks.settleUnitCredits,
  releaseRunReserve: creditMocks.releaseRunReserve,
  getCreditsState: creditMocks.getCreditsState,
  reserveCredits: creditMocks.reserveCredits,
}));

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const QUEUED_ID = "33333333-3333-4333-8333-333333333333";
const PAUSED_ID = "44444444-4444-4444-8444-444444444444";
const RUNNING_ID = "55555555-5555-4555-8555-555555555555";
const DONE_ID = "66666666-6666-4666-8666-666666666666";
const ORCHESTRATOR_ID = "77777777-7777-4777-8777-777777777777";
const CHILD_QUEUED_ID = "88888888-8888-4888-8888-888888888888";
const CHILD_RUNNING_ID = "99999999-9999-4999-8999-999999999999";
const FOREIGN_RUN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FOREIGN_JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UNKNOWN_JOB_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CREDIT_DATE = "2026-11-27";

type Row = Record<string, unknown>;

function pipelinePlan(): FrozenPipelinePlan {
  const units: FrozenPipelinePlan["units"] = [
    {
      kind: "crawl",
      payload: { url: "https://example.ru/" },
      laneContext: {},
      unitIndex: 0,
      idempotencyKey: "pipeline-unit-0-idempotency",
      costEstimate: 2,
      costUsdEstimate: 0,
    },
    {
      kind: "report_render",
      payload: { format: "md" },
      laneContext: {},
      unitIndex: 1,
      dependsOn: [0],
      idempotencyKey: "pipeline-unit-1-idempotency",
      costEstimate: 1,
      costUsdEstimate: 0,
    },
  ];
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
    creditsTotal: 3,
    costUsdTotal: 0,
  };
}

function fakeDatabase(options: { rows?: Row[]; runVisible?: boolean; creditsReserved?: number } = {}) {
  const rows: Row[] = (options.rows ?? [
    { id: QUEUED_ID, runId: RUN_ID, kind: "checks", status: "queued", costEstimate: 2, creditsSettled: false, unitIndex: null },
    { id: PAUSED_ID, runId: RUN_ID, kind: "checks", status: "paused", costEstimate: 1, creditsSettled: false, unitIndex: null },
    { id: RUNNING_ID, runId: RUN_ID, kind: "checks", status: "running", costEstimate: 4, creditsSettled: false, unitIndex: null },
    { id: DONE_ID, runId: RUN_ID, kind: "checks", status: "done", costEstimate: 3, creditsSettled: true, unitIndex: null },
    { id: FOREIGN_JOB_ID, runId: FOREIGN_RUN_ID, kind: "checks", status: "queued", costEstimate: 7, creditsSettled: false, unitIndex: null },
  ]).map((row) => ({ ...row }));
  const run: Row = {
    id: RUN_ID,
    status: "running",
    cancelRequested: false,
    initiatedBy: USER_ID,
    projectId: null,
    manifest: { creditDate: CREDIT_DATE },
    creditDate: CREDIT_DATE,
    creditsReserved: options.creditsReserved ?? 0,
  };
  const events: string[] = [];
  const queries: Array<{ sql: string; params: unknown[]; transactionId: number }> = [];
  const dialect = new PgDialect();
  const transactionIds = new WeakMap<object, number>();
  let nextTransactionId = 0;
  let lockRunTransactionId: number | null = null;
  let markerTransactionId: number | null = null;
  let terminalizeTransactionId: number | null = null;

  const runColumns: Array<[string, RegExp]> = [
    ["id", /(^|,)\s*(?:r\.)?id\s*(,|$)/],
    ["initiatedBy", /initiated_by AS "initiatedBy"/],
    ["creditDate", /AS "creditDate"/],
    ["status", /(^|,)\s*(?:r\.)?status\s*(,|$)/],
    ["manifest", /(^|,)\s*(?:r\.)?manifest\s*(,|$)/],
    ["projectId", /project_id AS "projectId"/],
    ["cancelRequested", /cancel_requested AS "cancelRequested"/],
  ];
  const jobColumns: Array<[string, RegExp]> = [
    ["id", /(^|,)\s*(?:j\.)?id\s*(,|$)/],
    ["runId", /run_id AS "runId"/],
    ["kind", /(^|,)\s*(?:j\.)?kind\s*(,|$)/],
    ["payload", /(^|,)\s*(?:j\.)?payload\s*(,|$)/],
    ["lane", /(^|,)\s*(?:j\.)?lane\s*(,|$)/],
    ["method", /(^|,)\s*(?:j\.)?method\s*(,|$)/],
    ["unitIndex", /unit_index AS "unitIndex"/],
    ["attempts", /(^|,)\s*(?:j\.)?attempts\s*(,|$)/],
    ["maxAttempts", /max_attempts AS "maxAttempts"/],
    ["costEstimate", /cost_estimate AS "costEstimate"/],
    ["errorClass", /error_class AS "errorClass"/],
    ["lockedBy", /locked_by AS "lockedBy"/],
    ["status", /(^|,)\s*(?:j\.)?status\s*(,|$)/],
    ["creditsSettled", /credits_settled AS "creditsSettled"/],
    ["completeness", /(^|,)\s*(?:j\.)?completeness\s*(,|$)/],
    ["cancelRequested", /cancel_requested AS "cancelRequested"/],
    ["idempotencyKey", /idempotency_key AS "idempotencyKey"/],
  ];

  function selectList(normalized: string, finalSelect = false): string {
    const marker = finalSelect ? normalized.lastIndexOf(" SELECT ") : normalized.indexOf("SELECT");
    const start = marker + (finalSelect ? " SELECT ".length : "SELECT".length);
    const end = normalized.indexOf(" FROM ", start);
    if (marker < 0 || end < 0) throw new Error(`Unable to read SELECT projection: ${normalized}`);
    return normalized.slice(start, end);
  }

  function project(source: Row, normalized: string, columns: Array<[string, RegExp]>, finalSelect = false): Row {
    const projection = selectList(normalized, finalSelect);
    const projected: Row = {};
    for (const [key, marker] of columns) {
      if (marker.test(projection)) projected[key] = source[key];
    }
    return projected;
  }

  function requireBindings(params: unknown[], expected: unknown[], statement: string): void {
    if (params.length !== expected.length || params.some((value, index) => value !== expected[index])) {
      throw new Error(`Unexpected ${statement} bindings: ${JSON.stringify(params)}`);
    }
  }

  function requireClauses(normalized: string, clauses: readonly string[], statement: string): void {
    for (const clause of clauses) {
      if (!normalized.includes(clause)) throw new Error(`${statement} is missing ${clause}: ${normalized}`);
    }
  }

  function replaceRow(target: Row, source: Row): void {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, source);
  }

  function snapshot(): { run: Row; rows: Row[] } {
    return { run: structuredClone(run), rows: structuredClone(rows) };
  }

  function restore(value: { run: Row; rows: Row[] }): void {
    replaceRow(run, value.run);
    rows.splice(0, rows.length, ...value.rows);
  }

  function targetInRun(id: unknown): Row {
    const target = rows.find((row) => row.id === id);
    if (!target || target.runId !== RUN_ID) throw new Error(`Unexpected cancellation target: ${JSON.stringify(id)}`);
    return target;
  }

  function sqlColumn(key: string): string {
    return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  }

  async function execute(query: SQL, transactionId: number | null): Promise<{ rows: Row[] }> {
    if (transactionId === null) throw new Error("Query executed outside a physical transaction");
    const { sql: text, params } = dialect.sqlToQuery(query);
    const normalized = text.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, params, transactionId });

    if (normalized.startsWith("SELECT ") && normalized.includes("JOIN jobs") && normalized.includes("FOR UPDATE OF r")) {
      events.push("lock-owner-run");
      requireClauses(normalized, ["FROM runs r", "JOIN jobs j ON j.run_id = r.id", "WHERE j.id = $1", "FOR UPDATE OF r"], "Owner run lock");
      if (params.length !== 1) throw new Error(`Unexpected owner run lock bindings: ${JSON.stringify(params)}`);
      const owner = rows.find((row) => row.id === params[0]);
      if (options.runVisible === false || !owner || owner.runId !== RUN_ID) return { rows: [] };
      return { rows: [project(run, normalized, runColumns)] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes("FROM runs") && normalized.includes("FOR UPDATE")) {
      events.push("lock-run");
      lockRunTransactionId = transactionId;
      requireClauses(normalized, ["FROM runs WHERE id = $1", "FOR UPDATE"], "Run lock");
      requireBindings(params, [RUN_ID], "run lock");
      if (options.runVisible === false) return { rows: [] };
      return { rows: [project(run, normalized, runColumns)] };
    }
    if (normalized.startsWith("WITH RECURSIVE dependents") && normalized.includes("FOR UPDATE OF j")) {
      events.push("select-dependents");
      requireClauses(normalized, ["j.run_id = $1", "j.id <> $2", "depends_on @> jsonb_build_array($3::text)"], "Dependent closure");
      requireBindings(params, [RUN_ID, params[1], params[2], RUN_ID, params[1]], "dependent closure");
      if (params.length !== 5) throw new Error(`Unexpected dependent closure bindings: ${JSON.stringify(params)}`);
      return { rows: [] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes("FROM jobs") && normalized.includes("unit_index IS NOT NULL")) {
      events.push("select-pipeline-children");
      requireClauses(normalized, ["WHERE run_id = $1", "id <> $2", "unit_index IS NOT NULL", "LIMIT 1"], "Pipeline child lookup");
      if (params.length !== 2 || params[0] !== RUN_ID) throw new Error(`Unexpected pipeline child bindings: ${JSON.stringify(params)}`);
      const child = rows.find((row) => row.runId === params[0] && row.id !== params[1] && row.unitIndex !== null);
      return { rows: child ? [project(child, normalized, jobColumns)] : [] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes("FROM jobs")
      && normalized.includes("WHERE id = $1 AND run_id = $2") && normalized.includes("FOR UPDATE")) {
      events.push("lock-jobs");
      requireClauses(normalized, ["FROM jobs", "WHERE id = $1 AND run_id = $2", "FOR UPDATE"], "Job lock");
      requireBindings(params, [params[0], params[1]], "job lock");
      if (params.length !== 2) throw new Error(`Unexpected job lock bindings: ${JSON.stringify(params)}`);
      const selected = rows.find((row) => row.id === params[0] && row.runId === params[1]);
      return { rows: selected ? [project(selected, normalized, jobColumns)] : [] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes("FROM jobs") && normalized.includes("FOR UPDATE")) {
      events.push("lock-jobs");
      requireClauses(normalized, ["FROM jobs", "WHERE run_id = $1", "FOR UPDATE"], "Run jobs lock");
      requireBindings(params, [RUN_ID], "run jobs lock");
      const selected = rows
        .filter((row) => row.runId === RUN_ID)
        .sort((left, right) => {
          const kindOrder = Number(right.kind === "pipeline_orchestrator") - Number(left.kind === "pipeline_orchestrator");
          const unitOrder = left.unitIndex === right.unitIndex
            ? 0
            : left.unitIndex === null ? 1 : right.unitIndex === null ? -1 : Number(left.unitIndex) - Number(right.unitIndex);
          return kindOrder || unitOrder || String(left.id).localeCompare(String(right.id));
        });
      return { rows: selected.map((row) => project(row, normalized, jobColumns)) };
    }
    if (normalized.startsWith("UPDATE jobs SET status = $1")) {
      requireClauses(normalized, [
        "error_class = $2",
        "last_error = $3",
        "locked_by = NULL",
        "locked_at = NULL",
        "heartbeat_at = NULL",
        "cancel_requested = true",
        "WHERE id = $4",
      ], "Terminal cancellation update");
      if (params.length !== 4 || params[0] !== "cancelled" || params[1] !== "cancelled" || typeof params[2] !== "string") {
        throw new Error(`Unexpected terminal cancellation bindings: ${JSON.stringify(params)}`);
      }
      events.push("terminalize-job");
      terminalizeTransactionId = transactionId;
      const target = targetInRun(params[3]);
      target.status = params[0];
      target.errorClass = params[1];
      target.lastError = params[2];
      target.lockedBy = null;
      target.lockedAt = null;
      target.heartbeatAt = null;
      if (normalized.includes("cancel_requested = true")) target.cancelRequested = true;
      if (normalized.includes("credits_settled = true")) target.creditsSettled = true;
      if (normalized.includes("updated_at = now()")) target.updatedAt = new Date("2026-11-27T10:04:00.000Z");
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE jobs") && normalized.includes("credits_settled = true")) {
      events.push("mark-settled");
      requireClauses(normalized, ["WHERE id = $1", "credits_settled = false"], "Settlement marker");
      requireBindings(params, [params[0]], "settlement marker");
      if (params.length !== 1) throw new Error(`Unexpected settlement marker bindings: ${JSON.stringify(params)}`);
      const target = targetInRun(params[0]);
      if (!target.creditsSettled) target.creditsSettled = true;
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE jobs") && normalized.includes("cancel_requested = true")) {
      events.push("request-cancel");
      requireClauses(normalized, ["UPDATE jobs SET cancel_requested = true", "WHERE id = $1"], "Cooperative cancellation marker");
      if (params.length !== 1) throw new Error(`Unexpected cooperative cancellation bindings: ${JSON.stringify(params)}`);
      const target = targetInRun(params[0]);
      if (normalized.includes("cancel_requested = true")) target.cancelRequested = true;
      return { rows: [] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes("count(*) FILTER")) {
      events.push("count-jobs");
      requireClauses(normalized, ["FROM jobs WHERE run_id = $1"], "Run counts");
      requireBindings(params, [RUN_ID], "run counts");
      const scoped = rows.filter((row) => row.runId === RUN_ID);
      const count = (statuses: string[]): string => String(scoped.filter((row) => statuses.includes(String(row.status))).length);
      const counts = {
        running: count(["running"]),
        paused: count(["paused"]),
        queued: count(["queued"]),
        done: count(["done"]),
        failed: count(["failed", "dead"]),
        cancelled: count(["cancelled"]),
        total: String(scoped.length),
      };
      const columns: Array<[string, RegExp]> = Object.keys(counts).map((key) => [key, new RegExp(`AS ${key}\\b`)]);
      return { rows: [project(counts, normalized, columns)] };
    }
    if (normalized.startsWith("UPDATE runs") && normalized.includes("cancel_requested = true")) {
      events.push("request-run-cancel");
      markerTransactionId = transactionId;
      requireClauses(normalized, ["UPDATE runs SET cancel_requested = true", "WHERE id = $1"], "Run cancellation marker");
      requireBindings(params, [RUN_ID], "run cancellation marker");
      run.cancelRequested = true;
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE runs") && normalized.includes("credits_reserved")) {
      requireClauses(normalized, ["credits_reserved = credits_reserved + $1::numeric", "WHERE id = $2"], "Queue reserve restore");
      if (params.length !== 2 || typeof params[0] !== "number") throw new Error(`Unexpected reserve restore bindings: ${JSON.stringify(params)}`);
      requireBindings(params, [params[0], RUN_ID], "queue reserve restore");
      events.push("restore-run-reserve");
      run.creditsReserved = Number(run.creditsReserved) + Number(params[0]);
      return { rows: [] };
    }
    if (normalized.startsWith("UPDATE runs")) {
      events.push("update-run");
      requireClauses(normalized, ["SET status = $1", "finished_at = CASE WHEN $2 THEN", "WHERE id = $3"], "Run status update");
      if (params.length !== 3 || typeof params[0] !== "string" || typeof params[1] !== "boolean") {
        throw new Error(`Unexpected run status bindings: ${JSON.stringify(params)}`);
      }
      requireBindings(params, [params[0], params[1], RUN_ID], "run status update");
      run.status = params[0];
      run.finishedAt = params[1] ? run.finishedAt ?? new Date("2026-11-27T00:00:00.000Z") : null;
      return { rows: [] };
    }
    if (normalized.startsWith("SELECT ") && normalized.includes('initiated_by AS "initiatedBy"')) {
      events.push("select-run-billing");
      requireClauses(normalized, ["FROM runs WHERE id = $1"], "Run billing lookup");
      requireBindings(params, [RUN_ID], "run billing lookup");
      const columns: Array<[string, RegExp]> = [
        ["initiatedBy", /initiated_by AS "initiatedBy"/],
        ["creditDate", /AS "creditDate"/],
        ["status", /(^|,)\s*status\s*(,|$)/],
      ];
      return { rows: [project(run, normalized, columns)] };
    }
    if (normalized.startsWith("UPDATE credits")) {
      events.push("raw-credit-update");
      return { rows: [] };
    }
    if (normalized.startsWith("INSERT INTO credit_ledger")) {
      events.push("raw-ledger-insert");
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in cancel fake: ${normalized}`);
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
    let returningRequested = false;
    let returningSelection: string[] | null = null;

    function applyUpdate(): Row[] {
      if (transactionId === null) throw new Error("Update executed outside a physical transaction");
      if (mode !== "update" || table !== getTableName(jobs) || !condition || !updateValues) {
        throw new Error("Unexpected Drizzle update in cancel fake");
      }
      const where = dialect.sqlToQuery(condition);
      const entries = Object.entries(updateValues);
      const offset = entries.length;
      const whereSql = where.sql.replace(/\$(\d+)/g, (_match, index: string) => `$${Number(index) + offset}`);
      const assignments = entries.map(([key], index) => `${sqlColumn(key)} = $${index + 1}`).join(", ");
      const projection = returningRequested
        ? returningSelection === null ? " RETURNING *" : ` RETURNING ${returningSelection.map((key) => `${sqlColumn(key)} AS "${key}"`).join(", ")}`
        : "";
      queries.push({
        sql: `UPDATE jobs SET ${assignments} WHERE ${whereSql}${projection}`,
        params: [...entries.map(([, value]) => value), ...where.params],
        transactionId,
      });
      events.push("update-jobs");

      let matched: Row[];
      if (updateValues.status === "queued" && updateValues.attempts === 0) {
        requireClauses(where.sql, ['"jobs"."id" = $1', '"jobs"."status" = $2'], "Queue retry fence");
        requireBindings(where.params, [where.params[0], "dead"], "queue retry fence");
        matched = rows.filter((row) => row.id === where.params[0] && row.status === where.params[1]);
      } else if (updateValues.status === "cancelled") {
        requireClauses(where.sql, ['"jobs"."id" = $1', '"jobs"."status" in ($2, $3)'], "Discard fence");
        requireBindings(where.params, [where.params[0], "queued", "paused"], "discard fence");
        matched = rows.filter((row) => row.id === where.params[0] && ["queued", "paused"].includes(String(row.status)));
      } else {
        throw new Error(`Unexpected Drizzle job update: ${JSON.stringify(updateValues)}`);
      }
      for (const row of matched) Object.assign(row, updateValues);
      const result = !returningRequested
        ? []
        : matched.map((row) => returningSelection === null
          ? { ...row }
          : Object.fromEntries(returningSelection.map((key) => [key, row[key]])));
      mode = null;
      table = "";
      condition = undefined;
      updateValues = undefined;
      returningRequested = false;
      returningSelection = null;
      return result;
    }

    const handle = {
      execute: (query: SQL) => execute(query, transactionId),
      update(value: Parameters<Database["update"]>[0]) {
        if (getTableName(value as Parameters<typeof getTableName>[0]) !== getTableName(jobs)) {
          throw new Error("Unexpected update table");
        }
        mode = "update";
        table = getTableName(jobs);
        condition = undefined;
        updateValues = undefined;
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
      returning(selection?: Row) {
        returningRequested = true;
        returningSelection = selection ? Object.keys(selection) : null;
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
    rows,
    run,
    events,
    queries,
    transactionIdFor(handle: Database): number | null {
      return transactionIds.get(handle as object) ?? null;
    },
    get cancellationTransactions() {
      return { lockRunTransactionId, markerTransactionId, terminalizeTransactionId };
    },
  };
}

type FakeDatabase = ReturnType<typeof fakeDatabase>;

function expectRootTransaction(fake: FakeDatabase, transactionId: number, outcome: "commit" | "rollback"): void {
  expect(fake.events.filter((event) => event.startsWith("transaction:"))).toEqual([
    `transaction:start:${transactionId}`,
    `transaction:${outcome}:${transactionId}`,
  ]);
  expect(fake.queries.every((query) => query.transactionId === transactionId)).toBe(true);
}

beforeEach(() => {
  creditMocks.settleUnitCredits.mockReset();
  creditMocks.settleUnitCredits.mockResolvedValue(undefined);
  creditMocks.releaseRunReserve.mockReset();
  creditMocks.releaseRunReserve.mockResolvedValue(undefined);
  creditMocks.getCreditsState.mockReset();
  creditMocks.reserveCredits.mockReset();
  creditMocks.reserveCredits.mockResolvedValue(undefined);
});

describe("admin queue mutations", () => {
  it("restores a settled dead unit reserve before reopening it", async () => {
    const fake = fakeDatabase({ creditsReserved: 11, rows: [{
      id: QUEUED_ID, runId: RUN_ID, kind: "checks", status: "dead", attempts: 3, maxAttempts: 3,
      costEstimate: 2, creditsSettled: true, unitIndex: null, lockedBy: "worker-old",
      lockedAt: new Date("2026-11-27T01:00:00.000Z"), heartbeatAt: new Date("2026-11-27T01:00:00.000Z"),
      errorClass: "timeout", lastError: "timeout",
    }] });
    fake.run.status = "failed";
    creditMocks.getCreditsState.mockImplementation(async () => {
      fake.events.push("credits-state");
      return { dailyLimit: 20 };
    });
    creditMocks.reserveCredits.mockImplementation(async () => { fake.events.push("reserve-credits"); });

    await expect(retryDeadJob(fake.db, QUEUED_ID)).resolves.toBe(true);

    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-owner-run",
      "lock-jobs",
      "credits-state",
      "reserve-credits",
      "restore-run-reserve",
      "update-jobs",
      "lock-run",
      "count-jobs",
      "update-run",
      "transaction:commit:1",
    ]);
    expectRootTransaction(fake, 1, "commit");
    expect(creditMocks.getCreditsState).toHaveBeenCalledTimes(1);
    expect(creditMocks.reserveCredits).toHaveBeenCalledTimes(1);
    expect(creditMocks.getCreditsState).toHaveBeenCalledWith(expect.any(Object), USER_ID, CREDIT_DATE);
    expect(creditMocks.reserveCredits).toHaveBeenCalledWith(expect.any(Object), {
      userId: USER_ID, runId: RUN_ID, amount: 2, dailyLimit: 20, date: CREDIT_DATE,
    });
    expect(creditMocks.getCreditsState.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1]);
    expect(creditMocks.reserveCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1]);
    expect(fake.rows[0]).toMatchObject({
      status: "queued", attempts: 0, creditsSettled: false, lockedBy: null, lockedAt: null, heartbeatAt: null,
      errorClass: null, lastError: null, cancelRequested: false,
    });
    expect(fake.run).toMatchObject({ status: "running", creditsReserved: 13 });
    const restoreQuery = fake.queries.find((query) => query.sql.includes("credits_reserved = credits_reserved +"));
    expect(restoreQuery?.sql).toContain("credits_reserved = credits_reserved +");
    expect(restoreQuery?.params).toEqual([2, RUN_ID]);
    expect(restoreQuery?.transactionId).toBe(1);

    const firstEventCount = fake.events.length;
    const firstQueryCount = fake.queries.length;
    await expect(retryDeadJob(fake.db, QUEUED_ID)).resolves.toBe(false);

    expect(fake.events.slice(firstEventCount)).toEqual([
      "transaction:start:2",
      "lock-owner-run",
      "lock-jobs",
      "transaction:commit:2",
    ]);
    expect(fake.queries.slice(firstQueryCount).every((query) => query.transactionId === 2)).toBe(true);
    expect(creditMocks.getCreditsState).toHaveBeenCalledTimes(1);
    expect(creditMocks.reserveCredits).toHaveBeenCalledTimes(1);
    expect(fake.events.filter((event) => event === "restore-run-reserve")).toHaveLength(1);
    expect(fake.run.creditsReserved).toBe(13);
    expect(fake.rows[0]).toMatchObject({ status: "queued", attempts: 0, creditsSettled: false });
  });

  it("reopens an unsettled dead unit without restoring its reserve twice", async () => {
    const fake = fakeDatabase({ rows: [{
      id: QUEUED_ID, runId: RUN_ID, kind: "checks", status: "dead", attempts: 3, maxAttempts: 3,
      costEstimate: 2, creditsSettled: false, unitIndex: null,
    }] });

    await expect(retryDeadJob(fake.db, QUEUED_ID)).resolves.toBe(true);

    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-owner-run",
      "lock-jobs",
      "update-jobs",
      "lock-run",
      "count-jobs",
      "update-run",
      "transaction:commit:1",
    ]);
    expectRootTransaction(fake, 1, "commit");
    expect(creditMocks.getCreditsState).not.toHaveBeenCalled();
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
    expect(fake.rows[0]).toMatchObject({ status: "queued", creditsSettled: false, attempts: 0 });
    expect(fake.run.creditsReserved).toBe(0);
  });

  it("refuses to retry an orchestrator whose units are already materialized", async () => {
    const fake = fakeDatabase({ rows: [
      {
        id: ORCHESTRATOR_ID, runId: RUN_ID, kind: "pipeline_orchestrator", status: "dead",
        costEstimate: 3, creditsSettled: true, unitIndex: null, payload: { plan: pipelinePlan() },
      },
      {
        id: CHILD_QUEUED_ID, runId: RUN_ID, kind: "crawl", status: "done",
        costEstimate: 2, creditsSettled: true, unitIndex: 0,
      },
    ] });

    await expect(retryDeadJob(fake.db, ORCHESTRATOR_ID)).rejects.toThrow("cannot be retried directly");
    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-owner-run",
      "lock-jobs",
      "select-pipeline-children",
      "transaction:rollback:1",
    ]);
    expectRootTransaction(fake, 1, "rollback");
    expect(fake.queries.find((query) => query.sql.includes("unit_index IS NOT NULL"))?.params).toEqual([
      RUN_ID, ORCHESTRATOR_ID,
    ]);
    expect(creditMocks.reserveCredits).not.toHaveBeenCalled();
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
    expect(fake.rows[0]?.status).toBe("dead");
  });

  it("settles a discarded queued unit at zero spend and recomputes its run", async () => {
    const fake = fakeDatabase({ rows: [{
      id: QUEUED_ID, runId: RUN_ID, kind: "checks", status: "queued",
      costEstimate: 2, creditsSettled: false, unitIndex: null,
    }] });

    creditMocks.settleUnitCredits.mockImplementation(async () => { fake.events.push("settle-credits"); });

    await expect(discardJob(fake.db, QUEUED_ID)).resolves.toBe(true);

    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-owner-run",
      "lock-jobs",
      "update-jobs",
      "select-dependents",
      "settle-credits",
      "mark-settled",
      "lock-run",
      "count-jobs",
      "update-run",
      "transaction:commit:1",
    ]);
    expectRootTransaction(fake, 1, "commit");
    expect(fake.rows[0]).toMatchObject({
      status: "cancelled", creditsSettled: true, cancelRequested: true,
      lockedBy: null, lockedAt: null, heartbeatAt: null,
    });
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(1);
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(expect.any(Object), {
      userId: USER_ID, runId: RUN_ID, unitCost: 2, spend: 0, date: CREDIT_DATE, reason: "cancelled",
    });
    expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1]);
    expect(fake.run.status).toBe("cancelled");
  });

  it("discards a paused unit at zero spend with its own cost", async () => {
    const fake = fakeDatabase({ rows: [{
      id: PAUSED_ID, runId: RUN_ID, kind: "checks", status: "paused",
      costEstimate: 1.25, creditsSettled: false, unitIndex: null,
    }] });

    await expect(discardJob(fake.db, PAUSED_ID)).resolves.toBe(true);

    expect(fake.rows[0]).toMatchObject({ status: "cancelled", creditsSettled: true, cancelRequested: true });
    expectRootTransaction(fake, 1, "commit");
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(1);
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(expect.any(Object), {
      userId: USER_ID, runId: RUN_ID, unitCost: 1.25, spend: 0, date: CREDIT_DATE, reason: "cancelled",
    });
    expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1]);
  });

  it("rejects an unknown job before mutating any row or settling credits", async () => {
    const fake = fakeDatabase();
    const before = structuredClone({ rows: fake.rows, run: fake.run });

    await expect(discardJob(fake.db, UNKNOWN_JOB_ID)).rejects.toThrow("Job not found");

    expect(fake.events).toEqual(["transaction:start:1", "lock-owner-run", "transaction:rollback:1"]);
    expectRootTransaction(fake, 1, "rollback");
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0]).toMatchObject({ params: [UNKNOWN_JOB_ID], transactionId: 1 });
    expect(fake.queries[0]?.sql).toContain("WHERE j.id = $1");
    expect({ rows: fake.rows, run: fake.run }).toEqual(before);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });

  it("refuses to discard an orchestrator whose units are already materialized", async () => {
    const fake = fakeDatabase({ rows: [
      {
        id: ORCHESTRATOR_ID, runId: RUN_ID, kind: "pipeline_orchestrator", status: "paused",
        costEstimate: 3, creditsSettled: false, unitIndex: null, payload: { plan: pipelinePlan() },
      },
      {
        id: CHILD_QUEUED_ID, runId: RUN_ID, kind: "crawl", status: "queued",
        costEstimate: 2, creditsSettled: false, unitIndex: 0,
      },
    ] });

    await expect(discardJob(fake.db, ORCHESTRATOR_ID)).rejects.toThrow("cannot be discarded directly");
    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-owner-run",
      "lock-jobs",
      "select-pipeline-children",
      "transaction:rollback:1",
    ]);
    expectRootTransaction(fake, 1, "rollback");
    expect(fake.queries.find((query) => query.sql.includes("unit_index IS NOT NULL"))?.params).toEqual([
      RUN_ID, ORCHESTRATOR_ID,
    ]);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
    expect(fake.rows[0]?.status).toBe("paused");
  });
});

describe("requestRunCancel", () => {
  it("locks the run first and settles immediate cancellations exactly once at zero spend", async () => {
    const fake = fakeDatabase();
    creditMocks.settleUnitCredits.mockImplementation(async (_db: unknown, input: { unitCost: number }) => {
      fake.events.push(`settle-credits:${input.unitCost}`);
    });

    const result = await requestRunCancel(fake.db, RUN_ID);

    expect(result).toEqual({ cancelled: 2 });
    expect(fake.run.cancelRequested).toBe(true);
    const markerQuery = fake.queries.find((query) =>
      query.sql.startsWith("UPDATE runs") && query.sql.includes("cancel_requested = true"),
    );
    expect(markerQuery?.sql).toBe("UPDATE runs SET cancel_requested = true, updated_at = now() WHERE id = $1");
    expect(markerQuery?.params).toEqual([RUN_ID]);
    expect(markerQuery?.transactionId).toBe(1);
    expect(fake.cancellationTransactions).toEqual({
      lockRunTransactionId: 1,
      markerTransactionId: 1,
      terminalizeTransactionId: 1,
    });
    expectRootTransaction(fake, 1, "commit");
    expect(fake.rows.find((row) => row.id === QUEUED_ID)).toMatchObject({
      status: "cancelled", creditsSettled: true, lockedBy: null, lockedAt: null,
    });
    expect(fake.rows.find((row) => row.id === PAUSED_ID)).toMatchObject({
      status: "cancelled", creditsSettled: true, lockedBy: null, lockedAt: null,
    });
    expect(fake.rows.find((row) => row.id === RUNNING_ID)).toMatchObject({
      status: "running", creditsSettled: false, cancelRequested: true,
    });
    expect(fake.rows.find((row) => row.id === DONE_ID)).toMatchObject({
      status: "done", creditsSettled: true,
    });
    expect(fake.events).toEqual([
      "transaction:start:1",
      "lock-run",
      "request-run-cancel",
      "lock-jobs",
      "request-cancel",
      "terminalize-job",
      "settle-credits:2",
      "mark-settled",
      "terminalize-job",
      "settle-credits:1",
      "mark-settled",
      "lock-run",
      "count-jobs",
      "update-run",
      "transaction:commit:1",
    ]);
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledTimes(2);
    expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1, 1]);
    for (const jobId of [QUEUED_ID, PAUSED_ID]) {
      expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
        runId: RUN_ID,
        spend: 0,
        reason: "cancelled",
      }));
      expect(fake.rows.find((row) => row.id === jobId)?.creditsSettled).toBe(true);
    }
    expect(fake.events).not.toContain("raw-credit-update");
    expect(fake.events).not.toContain("raw-ledger-insert");
  });

  it("does not refund both a paused orchestrator and its materialized children", async () => {
    const fake = fakeDatabase({ rows: [
      {
        id: ORCHESTRATOR_ID, runId: RUN_ID, kind: "pipeline_orchestrator", status: "paused",
        costEstimate: 3, creditsSettled: false, unitIndex: null, payload: { plan: pipelinePlan() },
      },
      {
        id: CHILD_QUEUED_ID, runId: RUN_ID, kind: "crawl", status: "queued",
        costEstimate: 2, creditsSettled: false, unitIndex: 0,
        idempotencyKey: "pipeline-unit-0-idempotency",
      },
      {
        id: CHILD_RUNNING_ID, runId: RUN_ID, kind: "report_render", status: "running",
        costEstimate: 1, creditsSettled: false, unitIndex: 1,
        idempotencyKey: "pipeline-unit-1-idempotency",
      },
    ] });

    const result = await requestRunCancel(fake.db, RUN_ID);

    expect(result).toEqual({ cancelled: 2 });
    expect(fake.rows.find((row) => row.id === ORCHESTRATOR_ID)).toMatchObject({
      status: "cancelled", creditsSettled: true,
    });
    expect(fake.rows.find((row) => row.id === CHILD_QUEUED_ID)).toMatchObject({
      status: "cancelled", creditsSettled: true,
    });
    expect(fake.rows.find((row) => row.id === CHILD_RUNNING_ID)).toMatchObject({
      status: "running", creditsSettled: false, cancelRequested: true,
    });
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledOnce();
    expect(creditMocks.settleUnitCredits).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      runId: RUN_ID, unitCost: 2, spend: 0, reason: "cancelled",
    }));
    expect(creditMocks.settleUnitCredits.mock.calls.map(([handle]) => fake.transactionIdFor(handle))).toEqual([1]);
    expect(creditMocks.releaseRunReserve).not.toHaveBeenCalled();
  });

  it("rejects an invisible owning run before mutating any job", async () => {
    const fake = fakeDatabase({ runVisible: false });

    await expect(requestRunCancel(fake.db, RUN_ID)).rejects.toThrow("Run not found");
    expect(fake.events).toEqual(["transaction:start:1", "lock-run", "transaction:rollback:1"]);
    expect(fake.rows.every((row) => row.status !== "cancelled")).toBe(true);
    expect(creditMocks.settleUnitCredits).not.toHaveBeenCalled();
  });
});
