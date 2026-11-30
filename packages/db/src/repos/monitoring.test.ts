import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { currentWorkspaceId, type Database } from "../client";
import { NotFoundError } from "./access";
import {
  createProjectSnapshot,
  listProjectSnapshots,
  type CreateProjectSnapshotInput,
} from "./monitoring";

import type * as ClientModule from "../client";

vi.mock("../client", async (importOriginal) => ({
  ...await importOriginal<typeof ClientModule>(),
  currentWorkspaceId: vi.fn(() => "workspace-1"),
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const USER = { workspaceId: "workspace-1", userId: "user-1", role: "user" as const };
const ADMIN = { ...USER, role: "admin" as const };
const PROJECT = { id: PROJECT_ID, workspaceId: "workspace-1", ownerId: "user-1" };
const ROW = {
  id: "33333333-3333-4333-8333-333333333333",
  projectId: PROJECT_ID,
  date: "2026-11-26",
  label: "Daily audit",
  kind: "scheduled",
  data: { capturedAt: "2026-11-26T00:00:00.000Z", findings: [] },
  runId: RUN_ID,
  createdBy: USER.userId,
  createdAt: new Date("2026-11-26T00:00:00.000Z"),
};

function input(overrides: Partial<CreateProjectSnapshotInput> = {}): CreateProjectSnapshotInput {
  return {
    projectId: PROJECT_ID,
    date: "2026-11-26",
    label: "Daily audit",
    kind: "scheduled",
    data: ROW.data,
    runId: RUN_ID,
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
  chain.innerJoin = vi.fn(() => chain);
  chain.where = vi.fn((condition: SQL) => {
    conditions.push(condition);
    return chain;
  });
  chain.orderBy = vi.fn(() => chain);
  chain.limit = vi.fn(() => finish());
  chain.insert = vi.fn(() => chain);
  chain.values = vi.fn(() => chain);
  chain.returning = vi.fn(() => finish());
  return {
    db: chain as unknown as Database,
    conditions,
    insert: chain.insert,
    values: chain.values,
    innerJoin: chain.innerJoin,
    orderBy: chain.orderBy,
    limit: chain.limit,
  };
}

function query(condition: SQL) {
  return new PgDialect().sqlToQuery(condition);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentWorkspaceId).mockReturnValue("workspace-1");
});

describe("createProjectSnapshot", () => {
  it("checks project access and run ownership before persisting the snapshot", async () => {
    const fake = database([[PROJECT], [{ id: RUN_ID }], [ROW]]);

    await expect(createProjectSnapshot(fake.db, USER, input())).resolves.toEqual(ROW);

    expect(fake.values).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      date: "2026-11-26",
      label: "Daily audit",
      kind: "scheduled",
      data: ROW.data,
      runId: RUN_ID,
      createdBy: USER.userId,
    });
    expect(query(fake.conditions[0]!).params).toContain(PROJECT_ID);
    expect(query(fake.conditions[1]!).params).toEqual(expect.arrayContaining([RUN_ID, PROJECT_ID]));
    expect(query(fake.conditions[1]!).sql).toContain('"runs"."project_id"');
  });

  it("allows a manual snapshot without a run", async () => {
    const row = { ...ROW, kind: "manual", runId: null };
    const fake = database([[PROJECT], [row]]);

    await expect(createProjectSnapshot(fake.db, ADMIN, input({ kind: "manual", runId: undefined })))
      .resolves.toEqual(row);
    expect(fake.conditions).toHaveLength(1);
    expect(fake.values).toHaveBeenCalledWith(expect.objectContaining({ runId: null, createdBy: ADMIN.userId }));
  });

  it("rejects a project outside the actor workspace or ownership", async () => {
    const foreignProject = { ...PROJECT, workspaceId: "workspace-2" };
    const fake = database([[foreignProject]]);

    await expect(createProjectSnapshot(fake.db, USER, input())).rejects.toBeInstanceOf(NotFoundError);
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects a run belonging to another project", async () => {
    const fake = database([[PROJECT], []]);

    await expect(createProjectSnapshot(fake.db, USER, input())).rejects.toBeInstanceOf(NotFoundError);
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects a database scope that does not match the actor workspace", async () => {
    vi.mocked(currentWorkspaceId).mockReturnValue("workspace-2");
    const fake = database();

    await expect(createProjectSnapshot(fake.db, USER, input())).rejects.toThrow("workspace");
    expect(fake.conditions).toHaveLength(0);
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it("rejects an invalid date or blank label before querying", async () => {
    const fake = database();

    await expect(createProjectSnapshot(fake.db, USER, input({ date: "26.11.2026" }))).rejects.toThrow("date");
    await expect(createProjectSnapshot(fake.db, USER, input({ label: "   " }))).rejects.toThrow("label");
    expect(fake.conditions).toHaveLength(0);
  });
});

describe("listProjectSnapshots", () => {
  it("lists newest snapshots with explicit project, workspace and owner scope", async () => {
    const older = { ...ROW, id: "44444444-4444-4444-8444-444444444444", date: "2026-11-25" };
    const fake = database([[PROJECT], [ROW, older]]);

    await expect(listProjectSnapshots(fake.db, USER, PROJECT_ID, { limit: 10 })).resolves.toEqual([ROW, older]);

    expect(fake.innerJoin).toHaveBeenCalledOnce();
    expect(fake.orderBy).toHaveBeenCalledOnce();
    expect(fake.limit).toHaveBeenCalledWith(10);
    const statement = query(fake.conditions[1]!);
    expect(statement.sql).toContain('"project_snapshots"."project_id"');
    expect(statement.sql).toContain('"projects"."workspace_id"');
    expect(statement.sql).toContain('"projects"."owner_id"');
    expect(statement.params).toEqual(expect.arrayContaining([PROJECT_ID, "workspace-1", USER.userId]));
  });

  it("does not apply the owner filter for workspace admins and caps the limit", async () => {
    const fake = database([[PROJECT], []]);

    await listProjectSnapshots(fake.db, ADMIN, PROJECT_ID, { limit: 1_000 });

    expect(fake.limit).toHaveBeenCalledWith(500);
    const statement = query(fake.conditions[1]!);
    expect(statement.sql).not.toContain('"projects"."owner_id"');
    expect(statement.params).toEqual(expect.arrayContaining([PROJECT_ID, "workspace-1"]));
  });

  it("checks access before listing any snapshots", async () => {
    const fake = database([[]]);

    await expect(listProjectSnapshots(fake.db, USER, PROJECT_ID)).rejects.toBeInstanceOf(NotFoundError);
    expect(fake.conditions).toHaveLength(1);
    expect(fake.innerJoin).not.toHaveBeenCalled();
  });

  it("rejects a mismatched database workspace before querying", async () => {
    vi.mocked(currentWorkspaceId).mockReturnValue("workspace-2");
    const fake = database();

    await expect(listProjectSnapshots(fake.db, USER, PROJECT_ID)).rejects.toThrow("workspace");
    expect(fake.conditions).toHaveLength(0);
  });
});
