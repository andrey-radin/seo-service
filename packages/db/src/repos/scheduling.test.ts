import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ScheduleValidationError,
  claimDueScheduleOccurrences,
  createContentSchedule,
  getContentSchedule,
  listContentSchedules,
  nextCronOccurrence,
  scheduleOccurrenceKey,
  scheduleRetryAt,
} from "./scheduling";

import type * as ClientModule from "../client";
import { contentSchedules, projects } from "../schema/index";
import { NotFoundError } from "./access";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

beforeEach(() => {
  scope.workspaceId = "";
});

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const OTHER_WORKSPACE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const OTHER_PROJECT = "55555555-5555-4555-8555-555555555555";
const USER = "44444444-4444-4444-8444-444444444444";
const OTHER_USER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SCHEDULE = "11111111-1111-4111-8111-111111111111";
const actor = { userId: USER, workspaceId: WORKSPACE, role: "user" as const };

type Row = Record<string, unknown>;

function conditionColumns(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(conditionColumns);
  if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    if (Array.isArray(entry.queryChunks)) return conditionColumns(entry.queryChunks);
    if (typeof entry.name === "string" && entry.table) return [entry.name];
  }
  return [];
}

function conditionParams(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(conditionParams);
  if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    if (Array.isArray(entry.queryChunks)) return conditionParams(entry.queryChunks);
    if (entry.constructor?.name === "Param") {
    return Array.isArray(entry.value) ? entry.value : [entry.value];
  }
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? [value] : [];
}

function matchesEqualityCondition(condition: unknown, row: Row): boolean {
  if (Array.isArray(condition)) {
    return condition.length > 0 && condition.every((part) => matchesEqualityCondition(part, row));
  }
  if (!condition || typeof condition !== "object" || !Array.isArray((condition as { queryChunks?: unknown }).queryChunks)) {
    throw new Error("Unsupported schedule predicate in fake");
  }

  const chunks = (condition as { queryChunks: unknown[] }).queryChunks.filter((chunk) => {
    if (!chunk || typeof chunk !== "object") return true;
    const value = (chunk as { value?: unknown }).value;
    return !(Array.isArray(value) && value.length === 1 && (value[0] === "(" || value[0] === ")"));
  });
  if (chunks.length === 1 && chunks[0] && typeof chunks[0] === "object"
    && Array.isArray((chunks[0] as { queryChunks?: unknown }).queryChunks)) {
    return matchesEqualityCondition(chunks[0], row);
  }

  const terms: unknown[][] = [[]];
  const operators: string[] = [];
  for (const chunk of chunks) {
    if (chunk && typeof chunk === "object") {
      const value = (chunk as { value?: unknown }).value;
      const text = Array.isArray(value) && value.length === 1 && typeof value[0] === "string"
        ? value[0].trim()
        : null;
      if (text === "and" || text === "or") {
        operators.push(text);
        terms.push([]);
        continue;
      }
    }
    terms.at(-1)!.push(chunk);
  }
  const results = terms.map((term) => {
    const columns = conditionColumns(term).map((name) => name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()));
    const values = conditionParams(term);
    const text = conditionText(term);
    if (columns.length !== 1 || !text.includes(" = ")
      && !text.includes(" in ") || text.includes("<>") || text.includes("!=") || text.includes(" or ") || text.includes(" and ")) {
      throw new Error("Unsupported schedule predicate in fake");
    }
    if (text.includes(" in ")) return values.includes(row[columns[0]!]);
    return row[columns[0]!] === values[0];
  });
  if (operators.length === 0) return results[0]!;
  if (operators.some((operator) => operator !== operators[0])) {
    throw new Error("Unsupported mixed schedule predicate in fake");
  }
  return operators[0] === "or" ? results.some(Boolean) : results.every(Boolean);
}

function conditionText(value: unknown): string {
  if (Array.isArray(value)) return value.map(conditionText).join("");
  if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    if (Array.isArray(entry.queryChunks)) return conditionText(entry.queryChunks);
    if (entry.constructor?.name === "StringChunk") return (entry.value as string[]).join("");
  }
  return "";
}

function scheduleDatabase(input: {
  schedules?: Row[];
  projects?: Row[];
} = {}) {
  const rows: Record<string, Row[]> = {
    [getTableName(contentSchedules)]: input.schedules ?? [{
      id: SCHEDULE, workspaceId: WORKSPACE, projectId: PROJECT,
    }],
    [getTableName(projects)]: input.projects ?? [{
      id: PROJECT, workspaceId: WORKSPACE, ownerId: USER,
    }],
  };
  const queriedTables: string[] = [];
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where(condition: unknown) {
              const matching = () => {
                queriedTables.push(name);
                return (rows[name] ?? []).filter((row) => matchesEqualityCondition(condition, row));
              };
              return {
                limit: matching,
                orderBy() {
                  return { limit: matching };
                },
              };
            },
          };
        },
      };
    },
  };
  return { db: db as never, queriedTables };
}

describe("five-field cron calculation", () => {
  it("calculates timezone-aware strict-next occurrences and stable keys", () => {
    const after = new Date("2026-11-25T21:59:59.000Z");
    expect(nextCronOccurrence("0 0 * * *", "Europe/Moscow", after).toISOString())
      .toBe("2026-11-26T21:00:00.000Z");
    expect(nextCronOccurrence("0 0 * * *", "UTC", after).toISOString())
      .toBe("2026-11-26T00:00:00.000Z");
    expect(scheduleOccurrenceKey(new Date("2026-11-26T00:00:00.000Z")))
      .toBe("2026-11-26T00:00:00.000Z");
    expect(() => nextCronOccurrence("* * * * *", "UTC", new Date("invalid"))).toThrow(ScheduleValidationError);
  });

  it("supports weekday masks, Sunday=7 and standard DOM/DOW OR semantics", () => {
    expect(nextCronOccurrence("0 0 * * 1", "UTC", new Date("2026-11-22T00:00:00Z")).toISOString())
      .toBe("2026-11-23T00:00:00.000Z");
    expect(nextCronOccurrence("0 0 * * 7", "UTC", new Date("2026-11-28T00:00:00Z")).toISOString())
      .toBe("2026-11-29T00:00:00.000Z");
    // February 31 never exists, but OR semantics still matches Monday.
    expect(nextCronOccurrence("0 0 31 2 1", "UTC", new Date("2026-02-01T00:00:00Z")).toISOString())
      .toBe("2026-02-02T00:00:00.000Z");
  });

  it("skips nonexistent Berlin spring DST wall time instead of running at 03:00", () => {
    expect(nextCronOccurrence("30 2 * * *", "Europe/Berlin", new Date("2026-03-28T23:00:00Z")).toISOString())
      .toBe("2026-03-30T00:30:00.000Z");
  });

  it("uses the first occurrence when a fixed Berlin wall time repeats in autumn", () => {
    expect(nextCronOccurrence("30 2 * * *", "Europe/Berlin", new Date("2026-10-24T22:00:00Z")).toISOString())
      .toBe("2026-10-25T00:30:00.000Z");
    expect(nextCronOccurrence("30 2 * * *", "Europe/Berlin", new Date("2026-10-25T00:30:00Z")).toISOString())
      .toBe("2026-10-26T01:30:00.000Z");
  });

  it("handles leap days and rejects impossible calendars and extension syntax", () => {
    expect(nextCronOccurrence("0 0 29 2 *", "UTC", new Date("2026-03-01T00:00:00Z")).toISOString())
      .toBe("2028-02-29T00:00:00.000Z");
    for (const cron of ["0 0 31 2 *", "0 0 30 2 *", "@daily", "0 0 0 * * *", "5/10 * * * *", "0 0 ? * MON"]) {
      expect(() => nextCronOccurrence(cron, "UTC", new Date("2026-01-01T00:00:00Z")), cron)
        .toThrow(ScheduleValidationError);
    }
    expect(() => nextCronOccurrence("* * * * *", "Not/AZone", new Date())).toThrow(ScheduleValidationError);
  });
});

describe("schedule retry and tenant boundary", () => {
  it("reads a schedule through id, workspace and project predicates before checking project access", async () => {
    scope.workspaceId = WORKSPACE;
    const expected = { id: SCHEDULE, workspaceId: WORKSPACE, projectId: PROJECT };
    const fake = scheduleDatabase({
      schedules: [
        { id: "99999999-9999-4999-8999-999999999999", workspaceId: WORKSPACE, projectId: PROJECT },
        expected,
        { id: SCHEDULE, workspaceId: OTHER_WORKSPACE, projectId: PROJECT },
        { id: SCHEDULE, workspaceId: WORKSPACE, projectId: OTHER_PROJECT },
      ],
      projects: [
        { id: PROJECT, workspaceId: WORKSPACE, ownerId: USER },
        { id: PROJECT, workspaceId: OTHER_WORKSPACE, ownerId: USER },
      ],
    });

    await expect(getContentSchedule(fake.db, actor, SCHEDULE, PROJECT)).resolves.toEqual(expected);
    expect(fake.queriedTables).toEqual([getTableName(contentSchedules), getTableName(projects)]);
  });

  it("filters project schedules by operational kind without leaking content schedules", async () => {
    scope.workspaceId = WORKSPACE;
    const monitoring = { id: SCHEDULE, workspaceId: WORKSPACE, projectId: PROJECT, kind: "monitoring", status: "active", nextRunAt: new Date("2026-11-30T00:00:00Z") };
    const fake = scheduleDatabase({
      schedules: [
        { ...monitoring, id: "11111111-1111-4111-8111-111111111112", kind: "content_produce" },
        { ...monitoring, id: "11111111-1111-4111-8111-111111111113", kind: "neuro_monitoring" },
        monitoring,
        { ...monitoring, workspaceId: OTHER_WORKSPACE },
        { ...monitoring, projectId: OTHER_PROJECT },
      ],
    });
    const result = await listContentSchedules(fake.db, actor, {
      projectId: PROJECT,
      includeDisabled: true,
      kinds: ["monitoring"],
    } as never);
    expect(result.map((row) => row.id)).toEqual([SCHEDULE]);
  });

  it.each([
    ["another project", { id: SCHEDULE, workspaceId: WORKSPACE, projectId: OTHER_PROJECT }],
    ["another workspace", { id: SCHEDULE, workspaceId: OTHER_WORKSPACE, projectId: PROJECT }],
    ["a missing schedule", undefined],
  ])("returns 404 for %s without checking project access", async (_label, schedule) => {
    scope.workspaceId = WORKSPACE;
    const fake = scheduleDatabase({ schedules: schedule ? [schedule] : [] });

    await expect(getContentSchedule(fake.db, actor, SCHEDULE, PROJECT)).rejects.toBeInstanceOf(NotFoundError);
    expect(fake.queriedTables).toEqual([getTableName(contentSchedules)]);
  });

  it("returns 404 when the matching schedule belongs to a project the actor cannot access", async () => {
    scope.workspaceId = WORKSPACE;
    const fake = scheduleDatabase({
      projects: [{ id: PROJECT, workspaceId: WORKSPACE, ownerId: OTHER_USER }],
    });

    await expect(getContentSchedule(fake.db, actor, SCHEDULE, PROJECT)).rejects.toBeInstanceOf(NotFoundError);
    expect(fake.queriedTables).toEqual([getTableName(contentSchedules), getTableName(projects)]);
  });

  it("rejects invalid identifiers and workspace scope drift before querying", async () => {
    scope.workspaceId = WORKSPACE;
    const fake = scheduleDatabase();
    await expect(getContentSchedule(fake.db, actor, "not-a-uuid", PROJECT)).rejects.toBeInstanceOf(ScheduleValidationError);
    await expect(getContentSchedule(fake.db, actor, SCHEDULE, "not-a-uuid")).rejects.toBeInstanceOf(ScheduleValidationError);
    await expect(getContentSchedule(fake.db, { ...actor, userId: "not-a-uuid" }, SCHEDULE, PROJECT))
      .rejects.toBeInstanceOf(ScheduleValidationError);
    await expect(getContentSchedule(fake.db, { ...actor, workspaceId: "not-a-uuid" }, SCHEDULE, PROJECT))
      .rejects.toBeInstanceOf(ScheduleValidationError);
    scope.workspaceId = OTHER_WORKSPACE;
    await expect(getContentSchedule(fake.db, actor, SCHEDULE, PROJECT))
      .rejects.toBeInstanceOf(ScheduleValidationError);
    expect(fake.queriedTables).toEqual([]);
  });

  it("uses capped exponential backoff", () => {
    const now = new Date("2026-11-26T10:00:00Z");
    expect(scheduleRetryAt(now, 1).toISOString()).toBe("2026-11-26T10:00:30.000Z");
    expect(scheduleRetryAt(now, 2).toISOString()).toBe("2026-11-26T10:01:00.000Z");
    expect(scheduleRetryAt(now, 100).toISOString()).toBe("2026-11-26T10:15:00.000Z");
    expect(() => scheduleRetryAt(now, Number.NaN)).toThrow(ScheduleValidationError);
  });

  it("rejects raw schedule payloads before opening a transaction", async () => {
    scope.workspaceId = "22222222-2222-4222-8222-222222222222";
    const transaction = vi.fn();
    const db = { transaction } as never;
    await expect(createContentSchedule(db, {
      userId: "44444444-4444-4444-8444-444444444444",
      workspaceId: scope.workspaceId,
      role: "user",
    }, {
      projectId: "33333333-3333-4333-8333-333333333333",
      kind: "content_produce",
      payload: { topic: "unfrozen legacy input" },
      cron: "0 * * * *",
    })).rejects.toBeInstanceOf(ScheduleValidationError);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("fails closed before touching a fake DB when workspace scope differs", async () => {
    scope.workspaceId = "22222222-2222-4222-8222-222222222222";
    const execute = vi.fn();
    const transaction = vi.fn();
    const db = { execute, transaction } as never;
    await expect(claimDueScheduleOccurrences(db, {
      workspaceId: "33333333-3333-4333-8333-333333333333",
    })).rejects.toThrow(ScheduleValidationError);
    expect(transaction).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});
