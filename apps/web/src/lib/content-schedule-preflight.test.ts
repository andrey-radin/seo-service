import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({ assertProjectAccess: vi.fn() }));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  assertProjectAccess: mocks.assertProjectAccess,
}));

import {
  NotFoundError,
  clusters,
  keywordSets,
  publicationTargets,
  type Database,
} from "@seo/db";
import { assertContentReferences } from "./content-api";
import { getUsableContentPublicationTarget } from "./content-publication-targets";

const WORKSPACE = "88888888-8888-4888-8888-888888888888";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
const KEYWORD_SET = "33333333-3333-4333-8333-333333333333";
const CLUSTER = "44444444-4444-4444-8444-444444444444";
const TARGET = "55555555-5555-4555-8555-555555555555";
const actor = { userId: "66666666-6666-4666-8666-666666666666", workspaceId: WORKSPACE, role: "user" as const };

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
    throw new Error("Unsupported preflight predicate in fake");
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
      throw new Error("Unsupported preflight predicate in fake");
    }
    return row[columns[0]!] === values[0];
  });
  if (operators.length === 0) return results[0]!;
  if (operators.some((operator) => operator !== operators[0])) {
    throw new Error("Unsupported mixed preflight predicate in fake");
  }
  return operators[0] === "or" ? results.some(Boolean) : results.every(Boolean);
}

function preflightDatabase(rowsByTable: Record<string, Row[]>) {
  const queriedTables: string[] = [];
  const db = {
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where(condition: unknown) {
              return {
                limit: (count: number) => {
                  queriedTables.push(name);
                  return Promise.resolve((rowsByTable[name] ?? [])
                    .filter((row) => matchesEqualityCondition(condition, row))
                    .slice(0, count));
                },
              };
            },
          };
        },
      };
    },
  };
  return { db: db as unknown as Database, queriedTables };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
});

describe("content schedule server-side preflight", () => {
  it("distinguishes local and foreign keyword sets and clusters by project predicates", async () => {
    const local = preflightDatabase({
      [getTableName(keywordSets)]: [{ id: KEYWORD_SET, projectId: PROJECT }],
      [getTableName(clusters)]: [{ id: CLUSTER, projectId: PROJECT }],
    });
    await expect(assertContentReferences(local.db, actor, { projectId: PROJECT, keywordSetId: KEYWORD_SET }))
      .resolves.toBeUndefined();
    await expect(assertContentReferences(local.db, actor, { projectId: PROJECT, clusterId: CLUSTER }))
      .resolves.toBeUndefined();

    const foreign = preflightDatabase({
      [getTableName(keywordSets)]: [{ id: KEYWORD_SET, projectId: OTHER_PROJECT }],
      [getTableName(clusters)]: [{ id: CLUSTER, projectId: OTHER_PROJECT }],
    });
    await expect(assertContentReferences(foreign.db, actor, { projectId: PROJECT, keywordSetId: KEYWORD_SET }))
      .rejects.toBeInstanceOf(NotFoundError);
    await expect(assertContentReferences(foreign.db, actor, { projectId: PROJECT, clusterId: CLUSTER }))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a foreign publication target before reading its credential", async () => {
    const foreign = preflightDatabase({
      [getTableName(publicationTargets)]: [{
        id: TARGET,
        workspaceId: WORKSPACE,
        projectId: OTHER_PROJECT,
        credentialId: "77777777-7777-4777-8777-777777777777",
        adapter: "github_pr",
        contentPath: "content/articles",
        enabled: true,
      }],
    });

    await expect(getUsableContentPublicationTarget(foreign.db, actor, PROJECT, TARGET))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(foreign.queriedTables).toEqual([getTableName(publicationTargets)]);

    const foreignWorkspace = preflightDatabase({
      [getTableName(publicationTargets)]: [{
        id: TARGET,
        workspaceId: "99999999-9999-4999-8999-999999999999",
        projectId: PROJECT,
        credentialId: "77777777-7777-4777-8777-777777777777",
        adapter: "github_pr",
        contentPath: "content/articles",
        enabled: true,
      }],
    });
    await expect(getUsableContentPublicationTarget(foreignWorkspace.db, actor, PROJECT, TARGET))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(foreignWorkspace.queriedTables).toEqual([getTableName(publicationTargets)]);
  });
});
