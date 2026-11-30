import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DatabaseModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  assertProjectAccess: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@seo/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DatabaseModule>();
  return {
    ...actual,
    assertProjectAccess: mocks.assertProjectAccess,
    writeAuditLog: mocks.writeAuditLog,
  };
});

import { ContentValidationError, NotFoundError, type Database } from "@seo/db";
import {
  createContentPublicationTarget,
  deleteContentPublicationTarget,
  getUsableContentPublicationTarget,
  updateContentPublicationTarget,
} from "./content-publication-targets";

const WORKSPACE = "88888888-8888-4888-8888-888888888888";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TARGET = "66666666-6666-4666-8666-666666666666";
const CREDENTIAL = "99999999-9999-4999-8999-999999999999";
const OTHER_CREDENTIAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actor = { userId: "77777777-7777-4777-8777-777777777777", workspaceId: WORKSPACE, role: "user" as const };

function credential(overrides: Record<string, unknown> = {}) {
  return {
    id: CREDENTIAL,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    scope: "project",
    provider: "github",
    kind: "static",
    status: "valid",
    ...overrides,
  };
}

function target(overrides: Record<string, unknown> = {}) {
  return {
    id: TARGET,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    name: "Сайт",
    adapter: "github_pr",
    repository: "org/site",
    baseBranch: "main",
    contentPath: "content/articles",
    liveUrl: "https://example.ru",
    credentialId: CREDENTIAL,
    enabled: true,
    ...overrides,
  };
}

function fakeDb(input: {
  selectResults?: Array<Array<Record<string, unknown>>>;
  insertResult?: Record<string, unknown>[];
  updateResult?: Record<string, unknown>[];
} = {}) {
  const selectResults = [...(input.selectResults ?? [])];
  const returning = (rows: Record<string, unknown>[]) => vi.fn(async () => rows);
  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(() => {
            const rows = selectResults.shift() ?? [];
            return {
              for: vi.fn(async () => rows),
              then: (resolve: (value: Record<string, unknown>[]) => unknown) => Promise.resolve(rows).then(resolve),
            };
          }),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({ returning: returning(input.insertResult ?? []) })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({ returning: returning(input.updateResult ?? []) })),
      })),
    })),
  };
  const transactionDb = {
    ...db,
    transaction: vi.fn(async (operation: (tx: Database) => Promise<unknown>) => operation(db as unknown as Database)),
  };
  return transactionDb;
}

const targetInput = {
  name: "Сайт",
  adapter: "github_pr" as const,
  repository: "org/site",
  baseBranch: "main",
  contentPath: "content/articles",
  liveUrl: "https://example.ru",
  credentialId: CREDENTIAL,
  enabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
  mocks.writeAuditLog.mockResolvedValue(undefined);
});

describe("publication target credential invariants", () => {
  it("accepts a valid project-scoped static GitHub credential even for a disabled new target", async () => {
    const db = fakeDb({ selectResults: [[credential()]], insertResult: [target({ enabled: false })] });
    const created = await createContentPublicationTarget(db as unknown as Database, actor, PROJECT, { ...targetInput, enabled: false });
    expect(created.enabled).toBe(false);
    expect(db.insert).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).toHaveBeenCalledOnce();
  });

  it("accepts a valid workspace-scoped static GitHub credential", async () => {
    const db = fakeDb({ selectResults: [[credential({ scope: "workspace", projectId: null })]], insertResult: [target()] });
    await expect(createContentPublicationTarget(db as unknown as Database, actor, PROJECT, targetInput)).resolves.toMatchObject({ id: TARGET });
  });

  it("rejects unknown credential status before inserting", async () => {
    const db = fakeDb({ selectResults: [[credential({ status: "unknown" })]] });
    await expect(createContentPublicationTarget(db as unknown as Database, actor, PROJECT, targetInput)).rejects.toBeInstanceOf(ContentValidationError);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("rejects a non-static or non-GitHub credential", async () => {
    const db = fakeDb({ selectResults: [[credential({ kind: "oauth" })]] });
    await expect(createContentPublicationTarget(db as unknown as Database, actor, PROJECT, targetInput)).rejects.toThrow("статическая GitHub");
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("returns not found for a credential outside the visible workspace/project scope", async () => {
    const db = fakeDb({ selectResults: [[]] });
    await expect(createContentPublicationTarget(db as unknown as Database, actor, PROJECT, targetInput)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a project credential whose stored scope points at another project", async () => {
    const db = fakeDb({ selectResults: [[credential({ projectId: "22222222-2222-4222-8222-222222222222" })]] });
    await expect(createContentPublicationTarget(db as unknown as Database, actor, PROJECT, targetInput)).rejects.toBeInstanceOf(ContentValidationError);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("rejects re-enabling a target whose credential is no longer valid", async () => {
    const db = fakeDb({ selectResults: [[target({ enabled: false })], [credential({ status: "expired" })]] });
    await expect(updateContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET, { enabled: true })).rejects.toBeInstanceOf(ContentValidationError);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("allows disabling a target with a now-invalid credential", async () => {
    const db = fakeDb({ selectResults: [[target()]], updateResult: [target({ enabled: false })] });
    const updated = await updateContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET, { enabled: false });
    expect(updated.enabled).toBe(false);
    expect(db.update).toHaveBeenCalledOnce();
  });

  it("validates a replacement credential even while the target remains disabled", async () => {
    const db = fakeDb({ selectResults: [[target({ enabled: false })], [credential({ id: OTHER_CREDENTIAL, status: "revoked" })]] });
    await expect(updateContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET, { credentialId: OTHER_CREDENTIAL })).rejects.toBeInstanceOf(ContentValidationError);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("requires a valid credential before release preflight", async () => {
    const db = fakeDb({ selectResults: [[target()], [credential({ status: "unknown" })]] });
    await expect(getUsableContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET)).rejects.toBeInstanceOf(ContentValidationError);
  });
});

describe("publication target deletion", () => {
  it("logically deletes a target while preserving publication references", async () => {
    const db = fakeDb({ selectResults: [[target()]], updateResult: [target({ enabled: false })] });
    const deleted = await deleteContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET);
    expect(deleted.enabled).toBe(false);
    expect(db.update).toHaveBeenCalledOnce();
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "content.publication_target.delete" }));
  });

  it("returns 404 for a foreign target", async () => {
    const db = fakeDb({ selectResults: [[]] });
    await expect(deleteContentPublicationTarget(db as unknown as Database, actor, PROJECT, TARGET)).rejects.toBeInstanceOf(NotFoundError);
    expect(db.update).not.toHaveBeenCalled();
  });
});
