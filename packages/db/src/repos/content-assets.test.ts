import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../client";
import { ContentConflictError } from "./content";
import {
  assertLocalContentAssetOwnership,
  recordLocalContentAsset,
  type LocalContentAssetInput,
} from "./content-assets";

import type * as ClientModule from "../client";

vi.mock("../client", async (importOriginal) => ({
  ...await importOriginal<typeof ClientModule>(),
  currentWorkspaceId: () => "workspace-1",
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR = { workspaceId: "workspace-1", userId: "user-1", role: "admin" as const };
const PROJECT = { id: PROJECT_ID, workspaceId: "workspace-1", ownerId: "other-user" };
const ITEM = { id: "item-1", workspaceId: "workspace-1", projectId: PROJECT_ID, kind: "article" };
const VERSION = { id: "version-1", workspaceId: "workspace-1", itemId: "item-1" };
const ASSET = {
  id: "asset-1",
  workspaceId: "workspace-1",
  projectId: PROJECT_ID,
  itemId: "item-1",
  versionId: "version-1",
  kind: "cover",
  path: "reports/run-1/content-assets/item-1/version-1/cover-abc.svg",
  url: null,
  alt: "Alt text",
  license: "LicenseRef-Proprietary",
  mimeType: "image/svg+xml" as const,
  width: 1200,
  height: 630,
  status: "ready" as const,
  metadata: { dedupeKey: "cover-key", sha256: "a".repeat(64), bytes: 100 },
  createdAt: new Date("2026-11-26T00:00:00.000Z"),
};

function input(overrides: Partial<LocalContentAssetInput> = {}): LocalContentAssetInput {
  return {
    projectId: PROJECT_ID,
    itemId: "item-1",
    versionId: "version-1",
    kind: "cover",
    path: ASSET.path,
    alt: ASSET.alt,
    license: ASSET.license,
    mimeType: ASSET.mimeType,
    width: ASSET.width,
    height: ASSET.height,
    status: ASSET.status,
    metadata: ASSET.metadata,
    ...overrides,
  };
}

function database(results: unknown[][] = []) {
  let index = 0;
  const conditions: SQL[] = [];
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const finish = () => Promise.resolve(results[index++] ?? []);
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn((condition: SQL) => {
    conditions.push(condition);
    return chain;
  });
  chain.limit = vi.fn(() => finish());
  chain.for = vi.fn(() => chain);
  chain.insert = vi.fn(() => chain);
  chain.update = vi.fn(() => chain);
  chain.values = vi.fn(() => chain);
  chain.onConflictDoNothing = vi.fn(() => chain);
  chain.returning = vi.fn(() => finish());
  chain.transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation(chain));
  return {
    db: chain as unknown as Database,
    conditions,
    insert: chain.insert,
    update: chain.update,
    forUpdate: chain.for,
  };
}

function query(condition: SQL) {
  return new PgDialect().sqlToQuery(condition);
}

beforeEach(() => vi.clearAllMocks());

describe("local content asset ownership", () => {
  it("scopes project, item and version to the actor workspace", async () => {
    const fake = database([[PROJECT], [ITEM], [VERSION]]);
    await assertLocalContentAssetOwnership(fake.db, ACTOR, input());

    const statements = fake.conditions.map(query);
    expect(statements[0]).toMatchObject({ params: [PROJECT_ID] });
    expect(statements[0]!.sql).toContain('"projects"."id"');
    expect(statements[1]!.sql).toContain('"content_items"."id"');
    expect(statements[1]!.params).toContain("workspace-1");
    expect(statements[1]!.params).toContain("item-1");
    expect(statements[2]!.sql).toContain('"item_id"');
    expect(statements[2]!.params).toContain("workspace-1");
    expect(statements[2]!.params).toContain("version-1");
  });

  it("rejects an item from another project", async () => {
    const fake = database([[PROJECT], []]);
    await expect(assertLocalContentAssetOwnership(fake.db, ACTOR, input()))
      .rejects.toThrow("belongs to another project or workspace");
    expect(fake.conditions).toHaveLength(2);
  });

  it("rejects a version that does not belong to the exact item", async () => {
    const fake = database([[PROJECT], [ITEM], []]);
    await expect(assertLocalContentAssetOwnership(fake.db, ACTOR, input()))
      .rejects.toThrow("belongs to another item or workspace");
  });
});

describe("recordLocalContentAsset", () => {
  it("locks the item, validates ownership, and inserts a local asset without content updates", async () => {
    const fake = database([[ITEM], [PROJECT], [VERSION], [], [ASSET]]);
    const result = await recordLocalContentAsset(fake.db, ACTOR, input());

    expect(result).toEqual({ asset: ASSET, reused: false });
    expect(fake.forUpdate).toHaveBeenCalledWith("update");
    expect(fake.insert).toHaveBeenCalledOnce();
    expect(fake.update).not.toHaveBeenCalled();
    expect([0, 2, 3].every((index) => query(fake.conditions[index]!).params.includes("workspace-1"))).toBe(true);
    expect(query(fake.conditions[3]!).sql).toContain('"metadata"');
  });

  it("reuses an identical deterministic asset on retry", async () => {
    const fake = database([[ITEM], [PROJECT], [VERSION], [ASSET]]);
    await expect(recordLocalContentAsset(fake.db, ACTOR, input()))
      .resolves.toEqual({ asset: ASSET, reused: true });
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects different bytes under the same deterministic key", async () => {
    const existing = { ...ASSET, metadata: { ...ASSET.metadata, sha256: "different" } };
    const fake = database([[ITEM], [PROJECT], [VERSION], [existing]]);
    await expect(recordLocalContentAsset(fake.db, ACTOR, input()))
      .rejects.toBeInstanceOf(ContentConflictError);
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects foreign ownership before inserting", async () => {
    const fake = database([[], [PROJECT]]);
    await expect(recordLocalContentAsset(fake.db, ACTOR, input())).rejects.toThrow();
    expect(fake.insert).not.toHaveBeenCalled();
  });
});
