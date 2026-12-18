import { getTableName } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import {
  claimDueScheduleOccurrences,
  completeScheduleOccurrenceByRun,
  markScheduleOccurrenceEnqueued,
  retryScheduleOccurrence,
  bindScheduleRunEnqueuer,
  type ScheduleRunEnqueueFunction,
} from "./scheduling";
import type { EnqueueRunInput } from "@seo/shared";

import type * as ClientModule from "../client";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const OTHER_USER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SCHEDULE = "55555555-5555-4555-8555-555555555555";
const RUN = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-11-26T10:00:00Z");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, any>;

function camel(name: string): string {
  return name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

function simplify(chunk: unknown): unknown {
  if (Array.isArray(chunk)) return chunk.map(simplify);
  if (chunk && typeof chunk === "object") {
    const value = chunk as Row;
    if (Array.isArray(value.queryChunks)) return simplify(value.queryChunks);
    if (value.constructor?.name === "StringChunk") return (value.value as string[]).join("");
    if (value.constructor?.name === "Param") return { param: value.value };
    if (typeof value.name === "string" && value.table) return { column: value.name };
  }
  return chunk;
}

function tokens(condition: unknown): unknown[] {
  const walk = (entry: unknown): unknown[] => {
    if (!Array.isArray(entry)) return [entry];
    return entry.flatMap(walk);
  };
  return walk(simplify(condition));
}

function equal(left: unknown, right: unknown): boolean {
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
  return left === right;
}

function matches(condition: unknown, row: Row): boolean {
  const parts = tokens(condition).filter((part) => part !== "" && part !== "(" && part !== ")");
  let result = true;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part && typeof part === "object" && "column" in part) {
      const column = (part as Row).column as string;
      const operator = String(parts[index + 1]).trim();
      if (operator.startsWith("->>")) {
        const inline = operator.slice(3).trim();
        const keyIndex = inline ? index + 1 : index + 2;
        const keyAndComparison = inline || String(parts[keyIndex]).trim();
        const equalityAt = keyAndComparison.indexOf("=");
        let key: string;
        let comparison: string;
        let expectedIndex: number;
        if (equalityAt >= 0) {
          key = keyAndComparison.slice(0, equalityAt).trim().replace(/^'|'$/g, "");
          comparison = "=";
          expectedIndex = keyIndex + 1;
        } else {
          key = keyAndComparison.replace(/^'|'$/g, "");
          comparison = String(parts[keyIndex + 1]).trim();
          expectedIndex = keyIndex + 2;
        }
        if (comparison !== "=") throw new Error(`Unsupported fake JSON operator ${comparison}`);
        const rawExpected = parts[expectedIndex];
        const expected = rawExpected && typeof rawExpected === "object" && "param" in rawExpected
          ? rawExpected.param
          : rawExpected;
        const container = row[camel(column)] as Row | undefined;
        const actual = container && typeof container === "object" ? container[key] : undefined;
        result = result && equal(actual, expected);
        index = expectedIndex;
        continue;
      }

      const rawExpected = parts[index + 2];
      const expected = rawExpected && typeof rawExpected === "object" && "param" in rawExpected
        ? rawExpected.param
        : rawExpected;
      const actual = row[camel(column)];
      if (operator === "=") {
        result = result && equal(actual, expected);
        index += 2;
      } else if (operator === "is null" || (operator === "is" && String(parts[index + 2]).trim() === "null")) {
        result = result && actual == null;
        index += operator === "is" ? 2 : 1;
      } else if (operator === "in") {
        const values = expected as unknown[];
        result = result && values.some((value) => equal(actual, value));
        index += 2;
      } else throw new Error(`Unsupported fake SQL operator ${String(operator)}`);
    } else if (String(part) === " and ") {
      continue;
    } else if (part !== undefined) {
      throw new Error(`Unsupported fake SQL token ${JSON.stringify(part)}`);
    }
  }
  return result;
}

function chunkText(value: unknown): string {
  if (Array.isArray(value)) return value.map(chunkText).join("");
  if (value && typeof value === "object") {
    const entry = value as Row;
    if (Array.isArray(entry.queryChunks)) return chunkText(entry.queryChunks);
    if (entry.constructor?.name === "StringChunk") return (entry.value as string[]).join("");
    return "";
  }
  return typeof value === "string" ? value : "";
}

function queryText(query: unknown): string {
  return chunkText((query as { queryChunks?: unknown[] }).queryChunks ?? []);
}

function queryParams(query: unknown): unknown[] {
  const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
  const values: unknown[] = [];
  const walk = (entry: unknown): void => {
    if (Array.isArray(entry)) {
      for (const value of entry) walk(value);
    } else if (entry instanceof Date) {
      values.push(entry);
    } else if (entry && typeof entry === "object" && "param" in entry) {
      values.push(entry.param);
    } else if (typeof entry === "string" && UUID_RE.test(entry)) {
      values.push(entry);
    }
  };
  walk(simplify(chunks));
  return values;
}

function assertLeaseQuery(
  query: unknown,
  assignment: "schedule" | "occurrence",
  tickNow?: Date | null,
): { now: Date; cutoff: Date } {
  const text = queryText(query)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replaceAll(WORKSPACE, "?")
    .replace(/= (?=,|and|$)/g, "= ?")
    .replace(/<$/, "< ?");
  const expectedText = assignment === "schedule"
    ? "update content_schedules s set next_run_at = ?, updated_at = now() from schedule_occurrences o where o.schedule_id = s.id and s.workspace_id = ? and o.workspace_id = ? and o.status = 'enqueued' and o.run_id is null and s.last_run_at < ?"
    : "update schedule_occurrences o set status = 'planned' from content_schedules s where o.schedule_id = s.id and s.workspace_id = ? and o.workspace_id = ? and o.status = 'enqueued' and o.run_id is null and s.last_run_at < ?";
  const values = queryParams(query);
  const now = assignment === "schedule" ? values[0] : tickNow;
  const cutoff = assignment === "schedule" ? values[3] : values[2];
  const workspaceValues = assignment === "schedule" ? values.slice(1, 3) : values.slice(0, 2);
  const expectedLength = assignment === "schedule" ? 4 : 3;
  if (text !== expectedText || values.length !== expectedLength
    || !(now instanceof Date) || !(cutoff instanceof Date)
    || workspaceValues.some((value) => value !== WORKSPACE)
    || now.getTime() - cutoff.getTime() !== 15 * 60_000) {
    throw new Error(`Lease recovery query drifted: ${text}; values=${values.map((value) =>
      value instanceof Date ? `Date(${value.toISOString()})` : String(value)).join("|")}`);
  }
  return { now, cutoff };
}

function project(row: Row, selection?: Row): Row {
  if (!selection) return { ...row };
  return Object.fromEntries(Object.entries(selection).map(([alias]) => [alias, row[alias]]));
}

function sortRows(rows: Row[], order: unknown): Row[] {
  if (order === null || order === undefined) return rows;
  const parts = tokens(order).filter((part): part is Row => Boolean(part && typeof part === "object" && "column" in part));
  return rows.sort((left, right) => {
    for (const part of parts) {
      const key = camel(part.column as string);
      const a = left[key] as string | number | Date;
      const b = right[key] as string | number | Date;
      const av = a instanceof Date ? a.getTime() : a;
      const bv = b instanceof Date ? b.getTime() : b;
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    return 0;
  });
}

/** In-memory fake of the small Drizzle surface used by the claim transaction. */
function fakeDatabase() {
  const state = {
    contentSchedules: [] as Row[],
    scheduleOccurrences: [] as Row[],
    runs: [] as Row[],
    users: [{ id: USER, workspaceId: WORKSPACE, role: "user", blockedAt: null }] as Row[],
  };
  const rawQueries: string[] = [];
  let sequence = 0;
  let tail: Promise<void> = Promise.resolve();
  let transactionDepth = 0;
  let leaseNow: Date | null = null;
  const db: Row = {
    state,
    rawQueries,
    async transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
      if (transactionDepth > 0) return operation(db as unknown as Database);
      const result = tail.then(async () => {
        transactionDepth += 1;
        try { return await operation(db as unknown as Database); }
        finally { transactionDepth -= 1; }
      });
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
    async execute(query: unknown) {
      const text = queryText(query);
      rawQueries.push(text);
      const dates = queryParams(query).filter((value): value is Date => value instanceof Date);
      if (text.includes("SELECT pg_advisory_xact_lock")) {
        return { rows: [] };
      }
      if (text.includes("FROM runs r")) {
        for (const occurrence of state.scheduleOccurrences) {
          const run = state.runs.find((candidate) => candidate.id === occurrence.runId);
          if (occurrence.status === "enqueued" && run && ["done", "partial", "failed", "cancelled"].includes(run.status)) {
            occurrence.status = ["done", "partial"].includes(run.status) ? "done" : "failed";
            occurrence.error = occurrence.status === "failed" ? `Run ${run.status}` : null;
          }
        }
        return { rows: [] };
      }
      if (text.includes("SET next_run_at =")) {
        const lease = assertLeaseQuery(query, "schedule");
        leaseNow = lease.now;
        const { now, cutoff } = lease;
        for (const schedule of state.contentSchedules) {
          if (schedule.workspaceId !== WORKSPACE || !(schedule.lastRunAt instanceof Date) || schedule.lastRunAt >= cutoff) continue;
          if (state.scheduleOccurrences.some((row) => row.scheduleId === schedule.id && row.status === "enqueued" && row.runId === null)) {
            schedule.nextRunAt = now;
          }
        }
        return { rows: [] };
      }
      if (text.includes("SET status = 'planned'")) {
        const { cutoff } = assertLeaseQuery(query, "occurrence", leaseNow);
        for (const occurrence of state.scheduleOccurrences) {
          const schedule = state.contentSchedules.find((row) => row.id === occurrence.scheduleId);
          if (occurrence.workspaceId === WORKSPACE && occurrence.status === "enqueued" && occurrence.runId === null
            && schedule?.lastRunAt < cutoff) {
            occurrence.status = "planned";
          }
        }
        return { rows: [] };
      }
      if (text.includes("SELECT s.id")) {
        const now = dates[0]!;
        const rows = state.contentSchedules.filter((schedule) => schedule.workspaceId === WORKSPACE
          && schedule.status === "active" && schedule.nextRunAt <= now).map((schedule) => ({
          id: schedule.id,
          workspaceId: schedule.workspaceId,
          projectId: schedule.projectId,
          itemId: schedule.itemId,
          kind: schedule.kind,
          payload: schedule.payload,
          cron: schedule.cron,
          timezone: schedule.timezone,
          nextRunAt: schedule.nextRunAt,
          createdBy: schedule.createdBy,
          creatorRole: "user",
        }));
        return { rows: sortRows(rows, null).slice(0, 2) };
      }
      throw new Error(`Unsupported raw query: ${text.slice(0, 120)}`);
    },
    select(selection?: Row) {
      let table = "";
      let condition: unknown;
      let limit = Number.POSITIVE_INFINITY;
      const builder = {
        from(value: unknown) { table = getTableName(value as never); return builder; },
        where(value: unknown) { condition = value; return builder; },
        orderBy(...orders: unknown[]) {
          for (const order of [...orders].reverse()) sortRows(db[table] as Row[], order);
          return builder;
        },
        limit(value: number) { limit = value; return builder; },
        for() { return builder; },
        then(resolve: (rows: Row[]) => unknown, reject: (error: unknown) => unknown) {
          const source = db[table] as Row[];
          const filtered = table === "runs"
            ? source.filter((row) => matches(condition, row))
            : source.filter((row) => !condition || matches(condition, row));
          const rows = filtered.slice(0, limit);
          return Promise.resolve(rows.map((row) => project(row, selection))).then(resolve, reject);
        },
      };
      return builder;
    },
    insert(tableValue: unknown) {
      const table = getTableName(tableValue as never);
      let values: Row = {};
      let conflictTarget: unknown[] = [];
      const builder = {
        values(value: Row) { values = value; return builder; },
        onConflictDoNothing(input: { target: unknown[] }) { conflictTarget = input.target; return builder; },
        async returning(selection?: Row) {
          const keys = conflictTarget.map((column) => camel((column as { name: string }).name));
          if (keys.length > 0 && (db[table] as Row[]).some((row) => keys.every((key) => row[key] === values[key]))) return [];
          sequence += 1;
          const row = {
            id: `77777777-7777-4777-8777-${String(sequence).padStart(12, "0")}`,
            createdAt: new Date(),
            ...(table === "schedule_occurrences" ? { runId: null, error: null } : {}),
            ...values,
          };
          (db[table] as Row[]).push(row);
          return [project(row, selection)];
        },
      };
      return builder;
    },
    update(tableValue: unknown) {
      const table = getTableName(tableValue as never);
      let values: Row = {};
      let condition: unknown;
      const apply = (selection?: Row): Row[] => {
        const rows = (db[table] as Row[]).filter((row) => !condition || matches(condition, row));
        return rows.map((row) => {
          for (const [key, value] of Object.entries(values)) {
            if (key === "nextRunAt" && value && typeof value === "object" && "queryChunks" in value) {
              const retryAt = queryParams(value).filter((entry): entry is Date => entry instanceof Date).at(-1);
              if (retryAt && (!(row.nextRunAt instanceof Date) || retryAt < row.nextRunAt)) row.nextRunAt = retryAt;
            } else {
              row[key] = value;
            }
          }
          return project(row, selection);
        });
      };
      const builder = {
        set(value: Row) { values = value; return builder; },
        where(value: unknown) { condition = value; return builder; },
        async returning(selection?: Row) { return apply(selection); },
        then(resolve: (rows: Row[]) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve(apply()).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  Object.assign(db, state, {
    content_schedules: state.contentSchedules,
    schedule_occurrences: state.scheduleOccurrences,
    users: state.users,
  });
  return db;
}

function addSchedule(db: Row, nextRunAt = NOW): Row {
  const plan = {
    templateId: "content_produce",
    specId: "F-CONTENT-01",
    titleRu: "Scheduled article",
    input: { projectId: PROJECT, topic: "test" },
    context: { projectId: PROJECT },
    steps: [{ stepId: "plan", order: 0, kind: "content_plan", toolId: "content_plan", dependsOn: [], unitIndex: 0 }],
    units: [{ kind: "content_plan", payload: { projectId: PROJECT }, costEstimate: 0 }],
    creditsTotal: 0,
    costUsdTotal: 0,
  };
  const schedule = {
    id: SCHEDULE,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    itemId: null,
    kind: "content_produce",
    payload: {
      schemaVersion: 1,
      run: {
        kind: "pipeline",
        toolId: "pipeline:content_produce",
        projectId: PROJECT,
        initiatedBy: USER,
        manifest: { pipelinePlan: plan },
        units: plan.units,
      },
    },
    cron: "* * * * *",
    timezone: "UTC",
    status: "active",
    nextRunAt: new Date(nextRunAt),
    lastRunAt: null,
    createdBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
  };
  db.state.contentSchedules.push(schedule);
  return schedule;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  scope.workspaceId = WORKSPACE;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("atomic schedule occurrence claiming", () => {
  it("claims a due occurrence once under SKIP LOCKED and advances nextRunAt", async () => {
    const db = fakeDatabase();
    const schedule = addSchedule(db);
    const [first, concurrent] = await Promise.all([
      claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW }),
      claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW }),
    ]);
    expect([...first, ...concurrent], db.rawQueries.join("\n---\n")).toHaveLength(1);
    expect(db.state.scheduleOccurrences).toHaveLength(1);
    expect(db.state.scheduleOccurrences[0]).toMatchObject({ scheduleId: SCHEDULE, status: "enqueued", idempotencyKey: NOW.toISOString() });
    expect(schedule.nextRunAt.toISOString()).toBe("2026-11-26T10:01:00.000Z");
    expect((db.rawQueries as string[]).some((query: string) => query.includes("FOR UPDATE OF s SKIP LOCKED"))).toBe(true);
    expect(await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW })).toEqual([]);
  });

  it("reuses the same occurrence after an enqueue failure and persists retry count", async () => {
    const db = fakeDatabase();
    addSchedule(db);
    const [claimed] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW });
    expect(claimed).toBeDefined();
    const retryAt = new Date("2026-11-26T10:00:30Z");
    expect(await retryScheduleOccurrence(db as unknown as Database, {
      workspaceId: WORKSPACE,
      occurrenceId: claimed!.occurrenceId,
      error: new Error("database temporarily unavailable"),
      retryAt,
    })).toBe(true);
    expect(db.state.scheduleOccurrences[0].error).toContain("[schedule-enqueue-attempt=1]");
    const [again] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: retryAt });
    expect(again?.occurrenceId).toBe(claimed!.occurrenceId);
    expect(again?.failureCount).toBe(1);
    expect(db.state.scheduleOccurrences).toHaveLength(1);
  });

  it("recovers a crashed claim after its lease without duplicating or waiting for the next cron slot", async () => {
    const db = fakeDatabase();
    const schedule = addSchedule(db);
    schedule.cron = "0 11 * * *";
    const [claimed] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW });
    const beforeLease = new Date(NOW.getTime() + 10 * 60_000);
    expect(await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: beforeLease })).toEqual([]);
    expect(db.state.scheduleOccurrences[0]).toMatchObject({ status: "enqueued", runId: null });
    expect(schedule.nextRunAt.toISOString()).toBe("2026-11-26T11:00:00.000Z");
    const afterLease = new Date(NOW.getTime() + 16 * 60_000);
    const [recovered] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: afterLease });
    expect(recovered?.occurrenceId).toBe(claimed!.occurrenceId);
    expect(recovered?.idempotencyKey).toBe(claimed!.idempotencyKey);
    expect(schedule.nextRunAt).toEqual(afterLease);
    expect(db.state.scheduleOccurrences).toHaveLength(1);
  });

  it("blocks overlap until the linked run becomes terminal, then permits the next occurrence", async () => {
    const db = fakeDatabase();
    addSchedule(db);
    const [claimed] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW });
    db.state.runs.push({
      id: RUN,
      projectId: PROJECT,
      status: "running",
      initiatedBy: USER,
      createdAt: NOW,
      manifest: { scheduleId: SCHEDULE, scheduleOccurrenceId: claimed!.occurrenceId },
    });
    expect(await markScheduleOccurrenceEnqueued(db as unknown as Database, {
      workspaceId: WORKSPACE,
      occurrenceId: claimed!.occurrenceId,
      runId: RUN,
    })).toBe(true);
    expect(await markScheduleOccurrenceEnqueued(db as unknown as Database, {
      workspaceId: WORKSPACE,
      occurrenceId: claimed!.occurrenceId,
      runId: RUN,
    })).toBe(true);
    expect(db.state.scheduleOccurrences[0]).toMatchObject({ status: "enqueued", runId: RUN });
    expect(await claimDueScheduleOccurrences(db as unknown as Database, {
      workspaceId: WORKSPACE,
      now: new Date("2026-11-26T10:02:00Z"),
    })).toEqual([]);
    expect(await completeScheduleOccurrenceByRun(db as unknown as Database, {
      workspaceId: WORKSPACE,
      runId: RUN,
      status: "done",
    })).toBe(true);
    const next = await claimDueScheduleOccurrences(db as unknown as Database, {
      workspaceId: WORKSPACE,
      now: new Date("2026-11-26T10:02:00Z"),
    });
    expect(next).toHaveLength(1);
    expect(next[0]?.occurrenceId).not.toBe(claimed!.occurrenceId);
    expect(db.state.scheduleOccurrences).toHaveLength(2);
  });

  it("enqueues a frozen schedule run with current deps and binds its exact lineage", async () => {
    const db = fakeDatabase();
    addSchedule(db);
    const [claimed] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW });
    const deps = {
      dailyCreditLimit: 321,
      cloudSearchAvailable: true,
      cloudWordstatAvailable: false,
      browserSerpAvailable: true,
      adminCreditOverride: false,
      chunkSizeOverride: 17,
    };
    const resolveDeps = vi.fn(() => deps);
    const enqueue = vi.fn<ScheduleRunEnqueueFunction>(async (_tx, _actor, input, receivedDeps) => {
      expect(receivedDeps).toBe(deps);
      db.state.runs.push({
        id: RUN,
        projectId: input.projectId,
        initiatedBy: input.initiatedBy,
        status: "running",
        createdAt: NOW,
        manifest: input.manifest,
      });
      return { runId: RUN };
    });
    const service = bindScheduleRunEnqueuer(db as unknown as Database, enqueue, resolveDeps);
    const run: EnqueueRunInput = {
      kind: "tool",
      projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      initiatedBy: OTHER_USER,
      units: [],
      manifest: { clientReference: "preserved" },
    };
    const actor = { userId: USER, workspaceId: WORKSPACE, role: "user" as const };
    const expectedManifest = {
      clientReference: "preserved",
      scheduleId: SCHEDULE,
      scheduleOccurrenceId: claimed!.occurrenceId,
      scheduleOccurrenceKey: claimed!.idempotencyKey,
      scheduleKind: claimed!.kind,
      scheduledAt: claimed!.scheduledAt.toISOString(),
    };

    await expect(service.enqueue({ occurrence: claimed!, run })).resolves.toEqual({ runId: RUN });
    expect(resolveDeps).toHaveBeenCalledWith(expect.anything(), actor, claimed);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const call = enqueue.mock.calls[0]!;
    expect(call[1]).toEqual(actor);
    expect(call[2]).toEqual({ ...run, projectId: PROJECT, initiatedBy: USER, manifest: expectedManifest });
    expect(call[3]).toBe(deps);
    expect(db.state.runs).toHaveLength(1);
    expect(db.state.runs[0]).toMatchObject({
      id: RUN,
      projectId: PROJECT,
      initiatedBy: USER,
      manifest: expectedManifest,
    });
    expect(db.state.scheduleOccurrences[0]).toMatchObject({ status: "enqueued", runId: RUN });
  });

  it("reuses an existing scheduled run without enqueueing or resolving paid dependencies", async () => {
    const db = fakeDatabase();
    addSchedule(db);
    const [claimed] = await claimDueScheduleOccurrences(db as unknown as Database, { workspaceId: WORKSPACE, now: NOW });
    const foreignRun = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const foreignInitiatorRun = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const foreignOccurrenceRun = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const foreignScheduleRun = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const foreignOccurrenceId = "12121212-1212-4212-8212-121212121212";
    const foreignScheduleId = "13131313-1313-4313-8313-131313131313";
    db.state.runs.push({
      id: foreignRun,
      projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      initiatedBy: USER,
      status: "running",
      createdAt: NOW,
      manifest: { scheduleId: SCHEDULE, scheduleOccurrenceId: claimed!.occurrenceId },
    });
    db.state.runs.push({
      id: foreignInitiatorRun,
      projectId: PROJECT,
      initiatedBy: OTHER_USER,
      status: "running",
      createdAt: NOW,
      manifest: { scheduleId: SCHEDULE, scheduleOccurrenceId: claimed!.occurrenceId },
    });
    db.state.runs.push({
      id: foreignOccurrenceRun,
      projectId: PROJECT,
      initiatedBy: USER,
      status: "running",
      createdAt: NOW,
      manifest: { scheduleId: SCHEDULE, scheduleOccurrenceId: foreignOccurrenceId },
    });
    db.state.runs.push({
      id: foreignScheduleRun,
      projectId: PROJECT,
      initiatedBy: USER,
      status: "running",
      createdAt: NOW,
      manifest: { scheduleId: foreignScheduleId, scheduleOccurrenceId: claimed!.occurrenceId },
    });
    db.state.runs.push({
      id: RUN,
      projectId: PROJECT,
      initiatedBy: USER,
      status: "running",
      createdAt: NOW,
      manifest: { scheduleId: SCHEDULE, scheduleOccurrenceId: claimed!.occurrenceId },
    });
    const enqueue = vi.fn<ScheduleRunEnqueueFunction>(async () => ({ runId: RUN }));
    const resolveDeps = vi.fn();
    const service = bindScheduleRunEnqueuer(db as unknown as Database, enqueue, resolveDeps);
    const run: EnqueueRunInput = {
      kind: "tool",
      projectId: PROJECT,
      initiatedBy: USER,
      units: [],
      manifest: {},
    };
    await expect(service.enqueue({ occurrence: claimed!, run })).resolves.toEqual({ runId: RUN });
    expect(enqueue).not.toHaveBeenCalled();
    expect(resolveDeps).not.toHaveBeenCalled();
    expect(db.state.runs).toHaveLength(5);
    expect(db.state.scheduleOccurrences[0]).toMatchObject({ status: "enqueued", runId: RUN });
  });
});
