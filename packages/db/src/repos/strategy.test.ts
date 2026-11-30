import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../client";
import { ContentValidationError } from "./content";
import {
  deterministicRecommendationId,
  listDuplicateAuditVersions,
  readGrowthEvidence,
  saveStrategyRecommendations,
  type SaveStrategyRecommendationsInput,
} from "./strategy";

import type * as ClientModule from "../client";

vi.mock("../client", async (importOriginal) => ({
  ...await importOriginal<typeof ClientModule>(),
  currentWorkspaceId: () => "workspace-1",
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR = { workspaceId: "workspace-1", userId: "user-1", role: "admin" as const };
const PROJECT = { id: PROJECT_ID, workspaceId: "workspace-1", ownerId: "other-user" };
const NOW = new Date("2026-11-26T00:00:00.000Z");
const EXPIRES = new Date("2026-12-10T00:00:00.000Z");
const ITEM = (id: string, draftVersionId: string | null = `version-${id}`) => ({
  id,
  workspaceId: "workspace-1",
  projectId: PROJECT_ID,
  kind: "article",
  slug: `slug-${id}`,
  primaryUrl: null,
  ownerId: "owner-1",
  status: "draft",
  revision: 1,
  draftVersionId,
  liveVersionId: null,
  createdAt: NOW,
  updatedAt: NOW,
});
const VERSION = (id: string, itemId: string) => ({
  id,
  workspaceId: "workspace-1",
  itemId,
  versionNo: 1,
  stage: "draft",
  content: { title: id },
  metadata: {},
  contentHash: "a".repeat(64),
  schemaVersion: "article.v1",
  promptVersion: null,
  model: null,
  parentVersionId: null,
  runId: null,
  createdBy: null,
  createdAt: NOW,
});

function database(results: unknown[][] = []) {
  let index = 0;
  const conditions: SQL[] = [];
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const finish = () => Promise.resolve(results[index++] ?? []);
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.innerJoin = vi.fn(() => chain);
  chain.where = vi.fn((condition: SQL) => {
    conditions.push(condition);
    return chain;
  });
  chain.orderBy = vi.fn(() => chain);
  chain.limit = vi.fn(() => finish());
  chain.then = vi.fn((resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
    finish().then(resolve, reject),
  );
  chain.insert = vi.fn(() => chain);
  chain.values = vi.fn(() => chain);
  chain.onConflictDoNothing = vi.fn(() => chain);
  chain.returning = vi.fn(() => finish());
  chain.update = vi.fn(() => chain);
  chain.set = vi.fn(() => chain);
  return {
    db: chain as unknown as Database,
    conditions,
    insert: chain.insert,
    update: chain.update,
  };
}

function query(condition: SQL) {
  return new PgDialect().sqlToQuery(condition);
}

function recommendation(overrides: Partial<SaveStrategyRecommendationsInput["recommendations"][number]> = {}) {
  return {
    dedupeKey: "gate:gate-1:fail",
    itemId: "item-1",
    type: "fix_blocking_gate",
    priority: 1 as const,
    title: "Fix gate",
    rationale: "Persisted gate failure",
    evidenceRefs: ["content_gate_result:gate-1"],
    data: { sourceId: "gate-1", observedAt: NOW.toISOString() },
    ...overrides,
  };
}

function storedRow(input = recommendation(), status = "open") {
  return {
    id: deterministicRecommendationId(ACTOR.workspaceId, PROJECT_ID, input.dedupeKey),
    workspaceId: "workspace-1",
    projectId: PROJECT_ID,
    itemId: input.itemId ?? null,
    type: input.type,
    priority: input.priority,
    title: input.title,
    rationale: input.rationale,
    evidenceRefs: input.evidenceRefs,
    data: { ...input.data, dedupeKey: input.dedupeKey },
    status,
    expiresAt: EXPIRES,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("listDuplicateAuditVersions", () => {
  it("returns only current versions from project-owned items and reports truncation", async () => {
    const items = [ITEM("item-1"), ITEM("item-2"), ITEM("item-3")];
    const versions = [VERSION("version-item-1", "item-1"), VERSION("version-item-2", "item-2")];
    const fake = database([[PROJECT], items, versions]);
    const result = await listDuplicateAuditVersions(fake.db, ACTOR, { projectId: PROJECT_ID, maxItems: 2 });

    expect(result.truncated).toBe(true);
    expect(result.versions.map((row) => row.versionId)).toEqual(["version-item-1", "version-item-2"]);
    expect(result.versions.every((row) => row.workspaceId === "workspace-1" && row.projectId === PROJECT_ID)).toBe(true);
    const statements = fake.conditions.map(query);
    expect(statements[0]!.params).toContain(PROJECT_ID);
    expect(statements[1]!.sql).toContain('"workspace_id"');
    expect(statements[1]!.sql).toContain('"project_id"');
    expect(statements[1]!.params).toContain("archived");
    expect(statements[2]!.params).toEqual(expect.arrayContaining(["workspace-1", "version-item-1", "version-item-2"]));
  });

  it("requires an exact current source item/version pair", async () => {
    const fake = database([[PROJECT], [ITEM("item-1")], [VERSION("version-item-1", "item-1")], [], []]);
    const result = await listDuplicateAuditVersions(fake.db, ACTOR, {
      projectId: PROJECT_ID, maxItems: 2, sourceItemId: "item-1", sourceVersionId: "version-item-1",
    });
    expect(result.versions.map((row) => row.versionId)).toEqual(["version-item-1"]);
    expect(query(fake.conditions[2]!).sql).toContain('"item_id"');
    expect(query(fake.conditions[2]!).params).toContain("version-item-1");
    expect(query(fake.conditions[3]!).params).toContain("item-1");
  });

  it("rejects a source version belonging to another item", async () => {
    const fake = database([[PROJECT], [ITEM("item-1")], []]);
    await expect(listDuplicateAuditVersions(fake.db, ACTOR, {
      projectId: PROJECT_ID, maxItems: 2, sourceItemId: "item-1", sourceVersionId: "foreign-version",
    })).rejects.toBeInstanceOf(ContentValidationError);
  });
});

describe("readGrowthEvidence", () => {
  it("reads blocking current gate failures, failed/stale publications and recent findings with explicit truncation", async () => {
    const gates = Array.from({ length: 501 }, (_, index) => ({
      workspaceId: "workspace-1", projectId: PROJECT_ID, id: `gate-${index}`, itemId: "item-1",
      versionId: "version-1", gateId: "duplicate", status: index % 2 ? "error" : "fail",
      evaluatorVersion: "v1", evidenceRefs: [], createdAt: NOW,
    }));
    const publications = [{
      workspaceId: "workspace-1", projectId: PROJECT_ID, id: "publication-1", itemId: "item-1",
      versionId: "version-1", operation: "publish", status: "failed", error: "provider failed",
      liveVerifiedAt: null, publishedAt: null, updatedAt: NOW,
    }];
    const findings = [{
      workspaceId: "workspace-1", projectId: PROJECT_ID, id: "finding-1", runId: "run-1",
      ruleId: "noindex", severity: "critical", url: "https://example.test", evidenceRefs: [], createdAt: NOW,
    }];
    const fake = database([[PROJECT], gates, publications, findings]);
    const result = await readGrowthEvidence(fake.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, lookbackDays: 28, stalePublicationDays: 28,
    });

    expect(result.gates).toHaveLength(500);
    expect(result.publications).toHaveLength(1);
    expect(result.findings).toHaveLength(1);
    expect(result.truncated).toEqual({ gates: true, publications: false, findings: false });
    const statements = fake.conditions.map(query);
    expect([1, 2, 3].every((index) => statements[index]!.params.includes("workspace-1"))).toBe(true);
    expect([1, 2, 3].every((index) => statements[index]!.params.includes(PROJECT_ID))).toBe(true);
    expect(statements[1]!.sql).toContain('"blocking"');
    expect(statements[1]!.sql).toContain('"draft_version_id"');
    expect(statements[2]!.params).toEqual(expect.arrayContaining(["failed", "published"]));
    expect(statements[2]!.sql).toContain('"live_verified_at"');
    expect(statements[3]!.params).toEqual(expect.arrayContaining(["critical", "warning"]));
  });
});

describe("saveStrategyRecommendations", () => {
  it("uses deterministic tenant/project-scoped v5-shaped IDs", () => {
    const first = deterministicRecommendationId("workspace-1", PROJECT_ID, "key");
    expect(first).toBe(deterministicRecommendationId("workspace-1", PROJECT_ID, "key"));
    expect(first).not.toBe(deterministicRecommendationId("workspace-2", PROJECT_ID, "key"));
    expect(first).not.toBe(deterministicRecommendationId("workspace-1", "project-2", "key"));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("inserts an evidence-backed recommendation and counts it as created", async () => {
    const inserted = storedRow();
    const fake = database([[PROJECT], [{ id: "item-1" }], [], [inserted]]);
    const result = await saveStrategyRecommendations(fake.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES, recommendations: [recommendation()],
    });
    expect(result).toMatchObject({ created: 1, updated: 0, reused: 0, recommendations: [inserted] });
    expect(fake.insert).toHaveBeenCalledOnce();
    expect(fake.update).not.toHaveBeenCalled();
    expect([1, 2].every((index) => query(fake.conditions[index]!).params.includes("workspace-1"))).toBe(true);
  });

  it("reuses an identical open recommendation", async () => {
    const fake = database([[PROJECT], [{ id: "item-1" }], [storedRow()]]);
    const result = await saveStrategyRecommendations(fake.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES, recommendations: [recommendation()],
    });
    expect(result).toMatchObject({ created: 0, updated: 0, reused: 1 });
    expect(fake.update).not.toHaveBeenCalled();
  });

  it("refreshes an open recommendation whose evidence or expiry changed", async () => {
    const old = { ...storedRow(), title: "Old title" };
    const updated = { ...storedRow(), title: "Fix gate" };
    const fake = database([[PROJECT], [{ id: "item-1" }], [old], [updated]]);
    const result = await saveStrategyRecommendations(fake.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES, recommendations: [recommendation()],
    });
    expect(result).toMatchObject({ created: 0, updated: 1, reused: 0 });
    expect(fake.update).toHaveBeenCalledOnce();
    expect(query(fake.conditions.at(-1)!).sql).toContain('"status"');
  });

  it.each(["accepted", "dismissed", "done"])("preserves human-controlled %s recommendations", async (status) => {
    const fake = database([[PROJECT], [{ id: "item-1" }], [storedRow(recommendation(), status)]]);
    const result = await saveStrategyRecommendations(fake.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES, recommendations: [recommendation()],
    });
    expect(result.reused).toBe(1);
    expect(fake.update).not.toHaveBeenCalled();
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects item references outside the project and recommendations without evidence", async () => {
    const foreign = database([[PROJECT], []]);
    await expect(saveStrategyRecommendations(foreign.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES, recommendations: [recommendation()],
    })).rejects.toBeInstanceOf(ContentValidationError);
    expect(foreign.insert).not.toHaveBeenCalled();

    const unsupported = database([[PROJECT]]);
    await expect(saveStrategyRecommendations(unsupported.db, ACTOR, {
      projectId: PROJECT_ID, now: NOW, expiresAt: EXPIRES,
      recommendations: [recommendation({ itemId: undefined, evidenceRefs: [] })],
    })).rejects.toBeInstanceOf(ContentValidationError);
    expect(unsupported.insert).not.toHaveBeenCalled();
  });
});
