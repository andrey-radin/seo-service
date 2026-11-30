import { getTableName } from "drizzle-orm";
import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared/contracts/content";
import { describe, expect, it, vi } from "vitest";
import type * as ClientModule from "../client";
import { contentGateResults, contentItems, contentReviews, contentSources, contentVersions, projects } from "../schema/index";
import { NotFoundError } from "./access";
import {
  canonicalContentUrl,
  contentHash,
  getContentDetail,
  getContentVersion,
  reviewContentVersion,
  stableJson,
} from "./content";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

describe("content version hashing", () => {
  it("канонизирует вложенные объекты независимо от порядка ключей", () => {
    expect(stableJson({ b: [2, { d: 4, c: 3 }], a: 1 })).toBe('{"a":1,"b":[2,{"c":3,"d":4}]}');
    expect(contentHash({ b: 2, a: 1 })).toBe(contentHash({ a: 1, b: 2 }));
  });

  it("меняет хэш при изменении содержимого версии", () => {
    expect(contentHash({ title: "one" })).not.toBe(contentHash({ title: "two" }));
    expect(contentHash(null)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("content URL preflight", () => {
  it("сравнивает canonical URL без fragment и завершающего slash", () => {
    expect(canonicalContentUrl("https://Example.ru/article/#part"))
      .toBe(canonicalContentUrl("https://example.ru/article"));
  });

  it("не склеивает разные пути и query", () => {
    expect(canonicalContentUrl("https://example.ru/a"))
      .not.toBe(canonicalContentUrl("https://example.ru/a?x=1"));
    expect(canonicalContentUrl("https://example.ru/a?x=1"))
      .not.toBe(canonicalContentUrl("https://example.ru/a?x=2"));
  });
});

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
    if (entry.constructor?.name === "Param") return [entry.value];
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? [value] : [];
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

function matchesEqualityCondition(condition: unknown, row: Row): boolean {
  if (Array.isArray(condition)) {
    return condition.length > 0 && condition.every((part) => matchesEqualityCondition(part, row));
  }
  if (!condition || typeof condition !== "object" || !Array.isArray((condition as { queryChunks?: unknown }).queryChunks)) {
    throw new Error("Unsupported content predicate in fake");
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
    if (columns.length !== 1 || values.length !== 1 || text !== " = "
      || text.includes("<>") || text.includes("!=") || text.includes(" or ") || text.includes(" and ")) {
      throw new Error("Unsupported content predicate in fake");
    }
    return row[columns[0]!] === values[0];
  });
  if (operators.length === 0) return results[0]!;
  if (operators.some((operator) => operator !== operators[0])) {
    throw new Error("Unsupported mixed content predicate in fake");
  }
  return operators[0] === "or" ? results.some(Boolean) : results.every(Boolean);
}

function versionDatabase(row: Row) {
  const queriedTables: string[] = [];
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where(condition: unknown) {
              return {
                limit: () => {
                  queriedTables.push(name);
                  return Promise.resolve(matchesEqualityCondition(condition, row) ? [row] : []);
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

describe("content detail source ordering", () => {
  it("uses the unique source id to break createdAt ties for deterministic MDX inputs", async () => {
    const workspaceId = "88888888-8888-4888-8888-888888888888";
    const projectId = "77777777-7777-4777-8777-777777777777";
    const userId = "99999999-9999-4999-8999-999999999999";
    const itemId = "11111111-1111-4111-8111-111111111111";
    const tiedAt = new Date("2026-11-27T00:00:00.000Z");
    const firstId = "10000000-0000-4000-8000-000000000001";
    const secondId = "10000000-0000-4000-8000-000000000002";
    scope.workspaceId = workspaceId;
    const item: Row = { id: itemId, workspaceId, projectId, draftVersionId: null };
    const project: Row = { id: projectId, workspaceId, ownerId: userId };
    // Deliberately return the rows in reverse id order, as PostgreSQL may do when
    // every createdAt value is equal and no secondary ORDER BY key exists.
    const sources: Row[] = [
      { id: secondId, workspaceId, itemId, externalRef: "source-b", createdAt: tiedAt },
      { id: firstId, workspaceId, itemId, externalRef: "source-a", createdAt: tiedAt },
    ];
    const db = {
      select() {
        return {
          from(table: unknown) {
            const name = getTableName(table as never);
            return {
              where(condition: unknown) {
                const rows = name === getTableName(contentItems) ? [item]
                  : name === getTableName(projects) ? [project]
                    : name === getTableName(contentSources) ? sources : [];
                return {
                  orderBy(...columns: Array<{ name: string }>) {
                    const ordered = [...rows];
                    if (name !== getTableName(contentSources)) return { limit: () => Promise.resolve(ordered) };
                    for (const column of columns.reverse()) {
                      const property = column.name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
                      ordered.sort((left, right) => {
                        const a = left[property] as string | Date;
                        const b = right[property] as string | Date;
                        if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
                        return String(a).localeCompare(String(b));
                      });
                    }
                    return { limit: () => Promise.resolve(ordered) };
                  },
                  limit: () => Promise.resolve(rows.filter((row) => matchesEqualityCondition(condition, row))),
                };
              },
            };
          },
        };
      },
    };

    const detail = await getContentDetail(db as never, { userId, workspaceId, role: "admin" }, itemId);

    expect(detail.sources.map((source) => source.id)).toEqual([firstId, secondId]);
  });
});

describe("content version tenancy", () => {
  const workspaceId = "88888888-8888-4888-8888-888888888888";
  const otherWorkspaceId = "99999999-9999-4999-8999-999999999999";
  const itemId = "11111111-1111-4111-8111-111111111111";
  const otherItemId = "22222222-2222-4222-8222-222222222222";
  const versionId = "33333333-3333-4333-8333-333333333333";

  it("returns only the exact version in the current workspace and requested item", async () => {
    scope.workspaceId = workspaceId;
    const expected = { id: versionId, itemId, workspaceId };
    const local = versionDatabase(expected);
    await expect(getContentVersion(local.db, itemId, versionId)).resolves.toEqual(expected);
    expect(local.queriedTables).toEqual([getTableName(contentVersions)]);
  });

  it("rejects an unknown version ID even when the item has another local version", async () => {
    scope.workspaceId = workspaceId;
    const local = versionDatabase({ id: "44444444-4444-4444-8444-444444444444", itemId, workspaceId });
    await expect(getContentVersion(local.db, itemId, versionId)).rejects.toThrow(NotFoundError);
  });

  it("rejects a version from another item even in the current workspace", async () => {
    scope.workspaceId = workspaceId;
    const foreign = versionDatabase({ id: versionId, itemId: otherItemId, workspaceId });
    await expect(getContentVersion(foreign.db, itemId, versionId)).rejects.toThrow(NotFoundError);
  });

  it("rejects a version from another workspace even in the requested item", async () => {
    scope.workspaceId = workspaceId;
    const foreign = versionDatabase({ id: versionId, itemId, workspaceId: otherWorkspaceId });
    await expect(getContentVersion(foreign.db, itemId, versionId)).rejects.toThrow(NotFoundError);
  });
});

const NON_PASS_STATUSES = ["warn", "skip", "fail", "error"] as const;

type ReviewGate = {
  id: string;
  workspaceId: string;
  itemId: string;
  versionId: string;
  gateId: string;
  status: "pass" | "fail" | "warn" | "skip" | "error";
  blocking: boolean;
  evaluatorVersion: string;
  details: Record<string, unknown>;
  evidenceRefs: string[];
};

function reviewDatabase(gates: ReviewGate[]) {
  const workspaceId = "88888888-8888-4888-8888-888888888888";
  const projectId = "77777777-7777-4777-8777-777777777777";
  const userId = "99999999-9999-4999-8999-999999999999";
  const itemId = "11111111-1111-4111-8111-111111111111";
  const versionId = "33333333-3333-4333-8333-333333333333";
  const item: Row = {
    id: itemId, workspaceId, projectId, slug: "statya", status: "review", revision: 1,
    draftVersionId: versionId, liveVersionId: null,
  };
  const version: Row = { id: versionId, workspaceId, itemId, stage: "fact_checked" };
  const project: Row = { id: projectId, workspaceId, ownerId: userId };
  const queriedTables: string[] = [];
  const lockedTables: string[] = [];
  const reviews: Row[] = [];
  const updates: string[] = [];

  function limited(rows: Row[], table: string) {
    const result = Promise.resolve(rows);
    return {
      for: () => {
        lockedTables.push(table);
        return result;
      },
      then: result.then.bind(result),
    };
  }

  const db = {
    transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation(db),
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where(condition: unknown) {
              queriedTables.push(name);
              if (name === getTableName(contentGateResults)) {
                const matching = gates.filter((gate) => matchesEqualityCondition(condition, gate));
                const result = Promise.resolve(matching);
                return {
                  for: () => {
                    lockedTables.push(name);
                    return result;
                  },
                  then: result.then.bind(result),
                };
              }
              const source = name === getTableName(contentItems) ? [item]
                : name === getTableName(contentVersions) ? [version]
                  : name === getTableName(projects) ? [project] : [];
              return { limit: () => limited(source.filter((row) => matchesEqualityCondition(condition, row)), name) };
            },
          };
        },
      };
    },
    insert(table: unknown) {
      const name = getTableName(table as never);
      return {
        values(value: Row) {
          if (name === getTableName(contentReviews)) {
            const review = { id: "review-1", createdAt: new Date("2026-11-27T00:00:00.000Z"), ...value };
            reviews.push(review);
            return { returning: async () => [review] };
          }
          return Promise.resolve();
        },
      };
    },
    update(table: unknown) {
      const name = getTableName(table as never);
      updates.push(name);
      return {
        set(value: Row) {
          return {
            where(condition: unknown) {
              if (name !== getTableName(contentItems) || !matchesEqualityCondition(condition, item)) return { returning: async () => [] };
              Object.assign(item, value);
              return { returning: async () => [item] };
            },
          };
        },
      };
    },
  };
  return {
    db: db as never,
    item,
    actor: { userId, workspaceId, role: "user" as const },
    input: { itemId, versionId },
    queriedTables,
    lockedTables,
    reviews,
    updates,
  };
}

function expectNoApprovalWrites(fake: ReturnType<typeof reviewDatabase>): void {
  expect(fake.reviews).toEqual([]);
  expect(fake.updates).toEqual([]);
  expect(fake.item.status).toBe("review");
}

function reviewGate(gateId: string, status: ReviewGate["status"], blocking = true): ReviewGate {
  return {
    id: `gate-${gateId}`,
    workspaceId: "88888888-8888-4888-8888-888888888888",
    itemId: "11111111-1111-4111-8111-111111111111",
    versionId: "33333333-3333-4333-8333-333333333333",
    gateId,
    status,
    blocking,
    evaluatorVersion: "v1",
    details: {},
    evidenceRefs: [],
  };
}

function passingRequiredGates(blocking = true): ReviewGate[] {
  return REQUIRED_BLOCKING_GATE_IDS.map((gateId) => reviewGate(gateId, "pass", blocking));
}

describe("content approval gate transaction", () => {
  it.each(REQUIRED_BLOCKING_GATE_IDS.flatMap((gateId) =>
    NON_PASS_STATUSES.map((status) => ({ gateId, status })),
  ))("rejects required non-blocking $gateId with $status", async ({ gateId, status }) => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase(passingRequiredGates(false).map((gate) =>
      gate.gateId === gateId ? { ...gate, status } : gate));

    await expect(reviewContentVersion(fake.db, fake.actor, { ...fake.input, decision: "approve" }))
      .rejects.toThrow(`Blocking content gates must pass before approval: ${gateId}`);
    expectNoApprovalWrites(fake);
  });

  it.each([
    { label: "empty", requiredGateIds: [] },
    { label: "subset", requiredGateIds: ["facts_evidence"] },
  ])("ignores a caller-supplied $label required gate policy", async ({ requiredGateIds }) => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase(passingRequiredGates(false).map((gate) =>
      gate.gateId === "ownership" ? { ...gate, status: "warn" as const } : gate));
    const untrustedInput = { ...fake.input, decision: "approve" as const, requiredGateIds };

    await expect(reviewContentVersion(fake.db, fake.actor, untrustedInput))
      .rejects.toThrow("Blocking content gates must pass before approval: ownership");
    expectNoApprovalWrites(fake);
  });

  it.each(REQUIRED_BLOCKING_GATE_IDS)("rejects approval when required %s is missing", async (missingGateId) => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase(passingRequiredGates(false).filter((gate) => gate.gateId !== missingGateId));

    await expect(reviewContentVersion(fake.db, fake.actor, { ...fake.input, decision: "approve" }))
      .rejects.toThrow(`Missing gate results: ${missingGateId}`);
    expectNoApprovalWrites(fake);
  });

  it.each(NON_PASS_STATUSES)("rejects a non-required blocking %s after all required gates pass", async (status) => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase([...passingRequiredGates(false), reviewGate("readability", status, true)]);

    await expect(reviewContentVersion(fake.db, fake.actor, { ...fake.input, decision: "approve" }))
      .rejects.toThrow("Blocking content gates must pass before approval: readability");
    expectNoApprovalWrites(fake);
  });

  it("approves when all required gates pass as non-blocking", async () => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase(passingRequiredGates(false));

    await expect(reviewContentVersion(fake.db, fake.actor, { ...fake.input, decision: "approve" }))
      .resolves.toMatchObject({ item: { status: "approved" } });
    expect(fake.reviews).toHaveLength(1);
    expect(fake.updates).toEqual([getTableName(contentItems)]);
  });

  it("locks the item before reading and locking gate rows for approval", async () => {
    scope.workspaceId = "88888888-8888-4888-8888-888888888888";
    const fake = reviewDatabase(passingRequiredGates());

    await expect(reviewContentVersion(fake.db, fake.actor, { ...fake.input, decision: "approve" }))
      .resolves.toMatchObject({ item: { status: "approved" } });
    expect(fake.lockedTables).toEqual([getTableName(contentItems), getTableName(contentGateResults)]);
    expect(fake.reviews).toHaveLength(1);
    expect(fake.updates).toEqual([getTableName(contentItems)]);
  });
});
