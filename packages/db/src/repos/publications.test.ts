import { createHash } from "node:crypto";
import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret, parseMasterKey } from "@seo/shared";
import type * as ClientModule from "../client";
import type * as AccessModule from "./access";
import type * as OutboxModule from "./outbox";
import {
  contentItems,
  contentReviews,
  contentVersions,
  credentials,
  publications,
  publicationAttempts,
  publicationTargets,
} from "../schema/index";
import { ContentConflictError } from "./content";
import * as publicationRepo from "./publications";
import {
  assertPublicationCredentialAccess,
  publicationFailureStatus,
  withPublicationCredential,
  type PublicationCredentialIdentity,
} from "./publications";

type Database = ClientModule.Database;

const accessMocks = vi.hoisted(() => ({ assertProjectAccess: vi.fn() }));
const outboxMocks = vi.hoisted(() => ({ enqueueNotificationOutbox: vi.fn() }));
vi.mock("./access", async (importOriginal) => ({
  ...(await importOriginal<typeof AccessModule>()),
  assertProjectAccess: accessMocks.assertProjectAccess,
}));
vi.mock("./outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof OutboxModule>()),
  enqueueNotificationOutbox: outboxMocks.enqueueNotificationOutbox,
}));

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const ACTOR = { userId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", role: "admin" as const };
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TARGET = {
  id: "44444444-4444-4444-8444-444444444444",
  workspaceId: ACTOR.workspaceId,
  projectId: PROJECT_ID,
  credentialId: "55555555-5555-4555-8555-555555555555",
  adapter: "github_pr",
  enabled: true,
};
const CREDENTIAL: PublicationCredentialIdentity = {
  id: TARGET.credentialId,
  workspaceId: ACTOR.workspaceId,
  projectId: null,
  scope: "workspace",
  provider: "github",
  kind: "static",
  status: "valid",
};

describe("publication credential boundary", () => {
  it("accepts only an owned static GitHub credential with a valid scope", () => {
    expect(() => assertPublicationCredentialAccess({ actor: ACTOR, target: TARGET, credential: CREDENTIAL })).not.toThrow();
    expect(() => assertPublicationCredentialAccess({
      actor: ACTOR,
      target: TARGET,
      credential: { ...CREDENTIAL, scope: "project", projectId: PROJECT_ID },
    })).not.toThrow();
  });

  it("rejects foreign workspace/project credentials and non-static or revoked providers", () => {
    const invalid: PublicationCredentialIdentity[] = [
      { ...CREDENTIAL, workspaceId: "66666666-6666-4666-8666-666666666666" },
      { ...CREDENTIAL, scope: "project", projectId: "77777777-7777-4777-8777-777777777777" },
      { ...CREDENTIAL, scope: "workspace", projectId: PROJECT_ID },
      { ...CREDENTIAL, provider: "gitlab" },
      { ...CREDENTIAL, kind: "oauth" },
      { ...CREDENTIAL, status: "revoked" },
      { ...CREDENTIAL, status: "expired" },
    ];
    for (const credential of invalid) {
      expect(() => assertPublicationCredentialAccess({ actor: ACTOR, target: TARGET, credential })).toThrow();
    }
  });

  it("releases the database transaction before invoking the provider callback", async () => {
    scope.workspaceId = ACTOR.workspaceId;
    accessMocks.assertProjectAccess.mockResolvedValue(undefined);
    const key = parseMasterKey(Buffer.alloc(32).toString("base64"), 1);
    const encrypted = encryptSecret("secret-token", key);
    const target = { ...TARGET, name: "Production", repository: "owner/site", baseBranch: "main", contentPath: "content/articles", liveUrl: "https://site.test", createdAt: new Date(), updatedAt: new Date() };
    const credential = { ...CREDENTIAL, ...encrypted };
    let transactionActive = false;
    const tx = {
      select() {
        return {
          from(table: unknown) {
            const row = getTableName(table as never) === getTableName(publicationTargets) ? target : credential;
            return { where: () => ({ limit: () => ({ for: async () => [row] }) }) };
          },
        };
      },
    };
    const db = {
      async transaction<T>(operation: (database: Database) => Promise<T>): Promise<T> {
        transactionActive = true;
        try {
          return await operation(tx as unknown as Database);
        } finally {
          transactionActive = false;
        }
      },
    };
    let activeDuringCallback: boolean | undefined;
    const result = await withPublicationCredential({
      db: db as unknown as Database,
      actor: ACTOR,
      target,
      keys: new Map([[1, key]]),
    }, async (token) => {
      activeDuringCallback = transactionActive;
      return token;
    });

    expect(result).toBe("secret-token");
    expect(activeDuringCallback).toBe(false);
  });

  it("redacts provider secrets while retaining only safe retry metadata and the error prototype", async () => {
    scope.workspaceId = ACTOR.workspaceId;
    accessMocks.assertProjectAccess.mockResolvedValue(undefined);
    const key = parseMasterKey(Buffer.alloc(32).toString("base64"), 1);
    const encrypted = encryptSecret("secret-token", key);
    const target = { ...TARGET, name: "Production", repository: "owner/site", baseBranch: "main", contentPath: "content/articles", liveUrl: "https://site.test", createdAt: new Date(), updatedAt: new Date() };
    const credential = { ...CREDENTIAL, ...encrypted };
    const tx = {
      select() {
        return {
          from(table: unknown) {
            const row = getTableName(table as never) === getTableName(publicationTargets) ? target : credential;
            return { where: () => ({ limit: () => ({ for: async () => [row] }) }) };
          },
        };
      },
    };
    const db = {
      async transaction<T>(operation: (database: Database) => Promise<T>): Promise<T> {
        return operation(tx as unknown as Database);
      },
    };
    class ProviderError extends Error {
      readonly status = 503;
      readonly code = "provider_unavailable";
      readonly retryable = true;
    }

    const providerFailure = new ProviderError("GitHub secret-token unavailable");
    providerFailure.stack = `ProviderError: GitHub secret-token unavailable\n    at secret-token/provider.ts:1:1`;
    Object.defineProperty(providerFailure, "cause", { value: new Error("response body secret-token"), configurable: true });
    Object.assign(providerFailure, { providerPayload: { token: "secret-token", body: "secret-token" } });
    const failure = await withPublicationCredential({
      db: db as unknown as Database,
      actor: ACTOR,
      target,
      keys: new Map([[1, key]]),
    }, async () => { throw providerFailure; }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({
      status: 503,
      code: "provider_unavailable",
      retryable: true,
      message: "GitHub [redacted] unavailable",
    });
    expect(String(failure)).not.toContain("secret-token");
    expect(failure).not.toHaveProperty("cause");
    expect(failure).not.toHaveProperty("providerPayload");
    expect((failure as Error).stack).toBeUndefined();
    expect(JSON.stringify(failure)).not.toContain("secret-token");
  });
});

describe("durable publication artifact", () => {
  it("preserves one immutable persisted MDX through create, PR mark and retry", async () => {
    scope.workspaceId = ACTOR.workspaceId;
    accessMocks.assertProjectAccess.mockResolvedValue(undefined);
    const persistedMdx = "# Exact persisted article\n\nDurable-only release bytes.\n";
    const rebuiltMdx = "# Freshly rebuilt article\n\nDifferent release bytes.\n";
    const expectedGithubPayload = {
      files: [{ path: "content/articles/article.mdx", content: persistedMdx }],
    };
    expect(rebuiltMdx).not.toBe(expectedGithubPayload.files[0]?.content);
    const artifact = {
      schemaVersion: 1 as const,
      operation: "publish" as const,
      itemId: "66666666-6666-4666-8666-666666666666",
      versionId: "77777777-7777-4777-8777-777777777777",
      targetId: TARGET.id,
      contentPath: "content/articles",
      filePath: expectedGithubPayload.files[0]!.path,
      repository: "owner/site",
      baseBranch: "main",
      targetLiveUrl: "https://site.test",
      canonicalUrl: "https://site.test/articles/article/",
      contentHash: "a".repeat(64),
      mdxSha256: createHash("sha256").update(persistedMdx).digest("hex"),
      publishedAt: "2026-11-27T10:00:00.000Z",
      mdx: persistedMdx,
    };
    const target = {
      ...TARGET,
      name: "Production",
      repository: artifact.repository,
      baseBranch: artifact.baseBranch,
      contentPath: artifact.contentPath,
      liveUrl: artifact.targetLiveUrl,
      createdAt: new Date("2026-11-27T09:00:00.000Z"),
      updatedAt: new Date("2026-11-27T09:00:00.000Z"),
    };
    const item = {
      id: artifact.itemId,
      workspaceId: ACTOR.workspaceId,
      projectId: PROJECT_ID,
      kind: "article",
      language: "ru",
      slug: "article",
      primaryUrl: artifact.canonicalUrl,
      ownerId: ACTOR.userId,
      status: "approved",
      revision: 2,
      draftVersionId: artifact.versionId,
      liveVersionId: null,
      createdAt: new Date("2026-11-27T09:00:00.000Z"),
      updatedAt: new Date("2026-11-27T09:00:00.000Z"),
    };
    const version = {
      id: artifact.versionId,
      workspaceId: ACTOR.workspaceId,
      itemId: artifact.itemId,
      versionNo: 1,
      stage: "fact_checked",
      content: { title: "Exact persisted article" },
      metadata: {},
      contentHash: artifact.contentHash,
      schemaVersion: "content-article.v1",
      promptVersion: null,
      model: null,
      parentVersionId: null,
      runId: null,
      createdBy: ACTOR.userId,
      createdAt: new Date("2026-11-27T09:00:00.000Z"),
    };
    let row: Record<string, unknown> | null = null;
    let artifactWrites = 0;
    const publicationId = "88888888-8888-4888-8888-888888888888";
    const attemptId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const attempt = {
      id: attemptId,
      publicationId,
      workspaceId: ACTOR.workspaceId,
      attemptNo: 1,
      status: "started",
      response: {},
      error: null,
      startedAt: new Date("2026-11-27T10:00:00.000Z"),
      finishedAt: null as Date | null,
    };
    const dialect = new PgDialect();

    function rowsFor(table: unknown): unknown[] {
      const name = getTableName(table as never);
      if (name === getTableName(contentItems)) return [item];
      if (name === getTableName(contentVersions)) return [version];
      if (name === getTableName(publicationTargets)) return [target];
      if (name === getTableName(contentReviews)) return [{ id: "99999999-9999-4999-8999-999999999999" }];
      if (name === getTableName(credentials)) return [CREDENTIAL];
      if (name === getTableName(publications)) return row ? [row] : [];
      if (name === getTableName(publicationAttempts)) return [attempt];
      return [];
    }

    function limited(rows: unknown[]) {
      const result = Promise.resolve(rows);
      return {
        limit: () => limited(rows),
        orderBy: () => limited(rows),
        for: () => result,
        then: result.then.bind(result),
      };
    }

    const tx = {
      select() {
        return {
          from(table: unknown) {
            return {
              where(condition: unknown) {
                if (getTableName(table as never) === getTableName(publicationAttempts)
                  && dialect.sqlToQuery(condition as SQL).params.length === 1) {
                  return limited([{ value: 1 }]);
                }
                return limited(rowsFor(table));
              },
            };
          },
        };
      },
      insert(table: unknown) {
        return {
          values(values: Record<string, unknown>) {
            if (getTableName(table as never) !== getTableName(publications)) return Promise.resolve();
            row = {
              id: publicationId,
              workspaceId: ACTOR.workspaceId,
              itemId: artifact.itemId,
              versionId: artifact.versionId,
              targetId: artifact.targetId,
              operation: artifact.operation,
              status: "publishing",
              branch: null,
              prNumber: null,
              prUrl: null,
              commitSha: null,
              liveVerifiedAt: null,
              idempotencyKey: "content:publish:durable-artifact",
              requestedBy: ACTOR.userId,
              error: null,
              createdAt: new Date("2026-11-27T10:00:00.000Z"),
              updatedAt: new Date("2026-11-27T10:00:00.000Z"),
              publishedAt: null,
              releaseArtifact: null,
              ...values,
            };
            const inserted = row;
            return { onConflictDoNothing: () => ({ returning: async () => [inserted] }) };
          },
        };
      },
      update(table: unknown) {
        return {
          set(values: Record<string, unknown>) {
            return {
              where() {
                const name = getTableName(table as never);
                if (name === getTableName(contentItems)) {
                  const { revision: _revision, ...itemValues } = values;
                  Object.assign(item, itemValues);
                  item.revision += 1;
                  return { returning: async () => [item] };
                }
                if (name === getTableName(publications) && row) {
                  if ("releaseArtifact" in values) artifactWrites += 1;
                  Object.assign(row, values);
                  return { returning: async () => [row] };
                }
                if (name === getTableName(publicationAttempts)) {
                  Object.assign(attempt, values);
                  return { returning: async () => [attempt] };
                }
                return { returning: async () => [] };
              },
            };
          },
        };
      },
    };
    const db = {
      async transaction<T>(operation: (database: Database) => Promise<T>): Promise<T> {
        return operation(tx as unknown as Database);
      },
    };
    const input = {
      itemId: item.id,
      versionId: version.id,
      targetId: target.id,
      operation: "publish" as const,
      idempotencyKey: "content:publish:durable-artifact",
    };
    const created = await publicationRepo.createPublication(db as unknown as Database, ACTOR, input);
    expect(created.publication.id).toBe(publicationId);

    await expect(publicationRepo.preparePublicationArtifact(db as unknown as Database, { publicationId, artifact }))
      .resolves.toEqual(artifact);
    await expect(publicationRepo.preparePublicationArtifact(db as unknown as Database, { publicationId, artifact }))
      .resolves.toEqual(artifact);
    // PostgreSQL jsonb does not preserve object key order. A replay of the same
    // artifact must not become a false immutability conflict after a DB round-trip.
    const reorderedArtifact = Object.fromEntries(Object.entries(row!.releaseArtifact as Record<string, unknown>).reverse());
    row!.releaseArtifact = reorderedArtifact;
    await expect(publicationRepo.preparePublicationArtifact(db as unknown as Database, { publicationId, artifact }))
      .resolves.toEqual(reorderedArtifact);
    expect(artifactWrites).toBe(1);

    const marked = await publicationRepo.markPublicationPrOpen(db as unknown as Database, {
      publicationId,
      branch: "seo/content-durable-artifact",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId,
    });
    const retried = await publicationRepo.createPublication(db as unknown as Database, ACTOR, input);

    expect(marked).toMatchObject({ status: "pr_open", releaseArtifact: artifact });
    expect(retried.publication).toEqual(marked);
    expect(marked.releaseArtifact).toMatchObject({
      filePath: expectedGithubPayload.files[0]!.path,
      mdx: expectedGithubPayload.files[0]!.content,
    });
    expect(marked.releaseArtifact?.mdx).not.toBe(rebuiltMdx);
    expect(artifactWrites).toBe(1);
  });
});

describe("publication artifact immutability", () => {
  const publicationId = "88888888-8888-4888-8888-888888888888";
  const mdx = "# Exact persisted article\n\nDurable-only release bytes.\n";
  const artifact = {
    schemaVersion: 1 as const,
    operation: "publish" as const,
    itemId: "66666666-6666-4666-8666-666666666666",
    versionId: "77777777-7777-4777-8777-777777777777",
    targetId: TARGET.id,
    contentPath: "content/articles",
    filePath: "content/articles/article.mdx",
    repository: "owner/site",
    baseBranch: "main",
    targetLiveUrl: "https://site.test",
    canonicalUrl: "https://site.test/articles/article/",
    contentHash: "a".repeat(64),
    mdxSha256: createHash("sha256").update(mdx).digest("hex"),
    publishedAt: "2026-11-27T10:00:00.000Z",
    mdx,
  };

  function artifactDatabase() {
    scope.workspaceId = ACTOR.workspaceId;
    const publication: Record<string, unknown> = {
      id: publicationId,
      workspaceId: ACTOR.workspaceId,
      itemId: artifact.itemId,
      versionId: artifact.versionId,
      targetId: artifact.targetId,
      operation: artifact.operation,
      status: "publishing",
      releaseArtifact: null,
    };
    let writes = 0;
    const tx = {
      select() {
        return {
          from() {
            return { where: () => ({ limit: () => ({ for: async () => [publication] }) }) };
          },
        };
      },
      update() {
        return {
          set(values: Record<string, unknown>) {
            return {
              where() {
                writes += 1;
                Object.assign(publication, values);
                return { returning: async () => [publication] };
              },
            };
          },
        };
      },
    };
    const db = {
      async transaction<T>(operation: (database: Database) => Promise<T>): Promise<T> {
        return operation(tx as unknown as Database);
      },
    };
    return { db: db as unknown as Database, publication, writes: () => writes };
  }

  it.each([
    { label: "MDX", change: () => ({ mdx: "# Different article\n", mdxSha256: createHash("sha256").update("# Different article\n").digest("hex") }) },
    { label: "publishedAt", change: () => ({ publishedAt: "2026-11-28T10:00:00.000Z" }) },
    { label: "content hash", change: () => ({ contentHash: "b".repeat(64) }) },
  ])("rejects an isolated $label change after the artifact was persisted", async ({ change }) => {
    const fake = artifactDatabase();
    await expect(publicationRepo.preparePublicationArtifact(fake.db, { publicationId, artifact })).resolves.toEqual(artifact);

    await expect(publicationRepo.preparePublicationArtifact(fake.db, {
      publicationId,
      artifact: { ...artifact, ...change() },
    })).rejects.toThrow("immutable");

    expect(fake.publication.releaseArtifact).toEqual(artifact);
    expect(fake.writes()).toBe(1);
  });
});

describe("publication attempt fencing", () => {
  const PUBLICATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const STALE_ATTEMPT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const CURRENT_ATTEMPT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  function attemptDatabase(initialStatus: "publishing" | "pr_open" | "verifying" | "published" = "publishing") {
    scope.workspaceId = ACTOR.workspaceId;
    const publication = {
      id: PUBLICATION_ID,
      workspaceId: ACTOR.workspaceId,
      itemId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      versionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      targetId: TARGET.id,
      operation: "publish",
      status: initialStatus,
      branch: initialStatus === "publishing" ? null : "seo/content-article",
      prNumber: initialStatus === "publishing" ? null : 42,
      prUrl: initialStatus === "publishing" ? null : "https://github.test/owner/site/pull/42",
      commitSha: initialStatus === "publishing" ? null : "commit-sha",
      liveVerifiedAt: null,
      idempotencyKey: "content:publish:attempt-fencing",
      requestedBy: ACTOR.userId,
      error: null,
      createdAt: new Date("2026-11-27T10:00:00.000Z"),
      updatedAt: new Date("2026-11-27T10:00:00.000Z"),
      publishedAt: null,
      releaseArtifact: null,
    };
    const item = {
      id: publication.itemId,
      workspaceId: ACTOR.workspaceId,
      projectId: PROJECT_ID,
      kind: "article",
      language: "ru",
      slug: "article",
      primaryUrl: "https://site.test/articles/article/",
      ownerId: ACTOR.userId,
      status: initialStatus === "published" ? "published" : "publishing",
      revision: 2,
      draftVersionId: publication.versionId,
      liveVersionId: null,
      createdAt: new Date("2026-11-27T09:00:00.000Z"),
      updatedAt: new Date("2026-11-27T09:00:00.000Z"),
    };
    const attempts = [
      { id: STALE_ATTEMPT_ID, publicationId: PUBLICATION_ID, workspaceId: ACTOR.workspaceId, attemptNo: 1, status: "failed" },
      { id: CURRENT_ATTEMPT_ID, publicationId: PUBLICATION_ID, workspaceId: ACTOR.workspaceId, attemptNo: 2, status: "started" },
    ];
    const writes = { publications: 0, items: 0, attempts: 0 };
    const controls = { failItemCas: false };
    const dialect = new PgDialect();
    let mode: "select" | "update" | null = null;
    let table = "";
    let condition: SQL | undefined;
    let values: Record<string, unknown> = {};
    const chain: Record<string, ReturnType<typeof vi.fn>> = {};
    const params = () => condition ? dialect.sqlToQuery(condition).params : [];
    const tableName = () => table;

    function matchesWhere(row: Record<string, unknown>): boolean {
      if (!condition) throw new Error("Missing publication predicate in fake");
      const query = dialect.sqlToQuery(condition);
      const comparisons = [...query.sql.matchAll(/"([^"]+)"\."([^"]+)" = \$(\d+)/g)];
      const unsupported = query.sql
        .replace(/"([^"]+)"\."([^"]+)" = \$\d+/g, "")
        .replace(/\band\b/gi, "")
        .replace(/[()\s]/g, "");
      if (comparisons.length === 0 || unsupported) throw new Error(`Unsupported publication predicate in fake: ${query.sql}`);
      return comparisons.every((comparison) => {
        const property = comparison[2]!.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
        return row[property] === query.params[Number(comparison[3]) - 1];
      });
    }

    function assignValues(row: Record<string, unknown>): void {
      for (const [key, value] of Object.entries(values)) {
        if (key === "revision" && value && typeof value === "object") row.revision = Number(row.revision) + 1;
        else row[key] = value;
      }
    }

    function selectedRows(): Record<string, unknown>[] {
      const queryParams = params();
      if (tableName() === getTableName(publications)) return matchesWhere(publication) ? [publication] : [];
      if (tableName() === getTableName(contentItems)) return matchesWhere(item) ? [item] : [];
      if (tableName() === getTableName(publicationAttempts)) {
        if (queryParams.length === 1 && queryParams[0] === PUBLICATION_ID) {
          const matching = attempts.filter((attempt) => attempt.publicationId === PUBLICATION_ID);
          return [{ value: Math.max(0, ...matching.map((attempt) => attempt.attemptNo)) }];
        }
        return attempts.filter(matchesWhere);
      }
      throw new Error(`Unexpected select table ${tableName()}`);
    }

    function updatedRows(): Array<Record<string, unknown>> {
      if (tableName() === getTableName(publicationAttempts)) {
        writes.attempts += 1;
        const attempt = attempts.find((candidate) => matchesWhere(candidate) && candidate.status === "started");
        if (!attempt) return [];
        assignValues(attempt);
        return [attempt];
      }
      if (tableName() === getTableName(publications)) {
        writes.publications += 1;
        if (!matchesWhere(publication)) return [];
        assignValues(publication);
        return [publication];
      }
      if (tableName() === getTableName(contentItems)) {
        writes.items += 1;
        if (controls.failItemCas || !matchesWhere(item)) return [];
        assignValues(item);
        return [item];
      }
      throw new Error(`Unexpected update table ${tableName()}`);
    }

    chain.select = vi.fn(() => { mode = "select"; return chain; });
    chain.from = vi.fn((value: unknown) => { table = getTableName(value as never); return chain; });
    chain.where = vi.fn((value: SQL) => { condition = value; return chain; });
    chain.limit = vi.fn(() => chain);
    chain.for = vi.fn(() => Promise.resolve(selectedRows()));
    chain.then = vi.fn((resolve: (value: Record<string, unknown>[]) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(mode === "select" ? selectedRows() : updatedRows()).then(resolve, reject));
    chain.update = vi.fn((value: unknown) => {
      mode = "update";
      table = getTableName(value as never);
      return chain;
    });
    chain.set = vi.fn((value: Record<string, unknown>) => { values = value; return chain; });
    chain.returning = vi.fn(() => Promise.resolve(updatedRows()));
    const db = {
      async transaction<T>(operation: (database: Database) => Promise<T>): Promise<T> {
        const snapshot = structuredClone({ publication, item, attempts });
        try {
          return await operation(chain as unknown as Database);
        } catch (error) {
          Object.assign(publication, snapshot.publication);
          Object.assign(item, snapshot.item);
          attempts.splice(0, attempts.length, ...snapshot.attempts);
          throw error;
        }
      },
    };
    return { db: db as unknown as Database, publication, item, attempts, writes, controls };
  }

  beforeEach(() => {
    outboxMocks.enqueueNotificationOutbox.mockReset();
    outboxMocks.enqueueNotificationOutbox.mockResolvedValue({ created: true });
  });

  it("allows the current attempt to fail and restore the content item", async () => {
    const fake = attemptDatabase();

    await publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      attemptId: CURRENT_ATTEMPT_ID,
      error: "Current provider failure",
    });

    expect(fake.publication.status).toBe("failed");
    expect(fake.item.status).toBe("approved");
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)?.status).toBe("failed");
    expect(outboxMocks.enqueueNotificationOutbox).toHaveBeenCalledOnce();
  });

  it("rejects a stale failure callback without changing publication, item or outbox", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      attemptId: STALE_ATTEMPT_ID,
      error: "Stale provider failure",
    })).rejects.toThrow("stale");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.item.status).toBe("publishing");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("rejects PR opening without a fenced attempt before changing publication state", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.markPublicationPrOpen(fake.db, {
      publicationId: PUBLICATION_ID,
      branch: "seo/content-article",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId: undefined as unknown as string,
    })).rejects.toThrow("requires an attempt");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.publication.branch).toBeNull();
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)?.status).toBe("started");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
  });

  it.each(["failed", "succeeded"] as const)("rejects PR opening when the current attempt is already %s", async (status) => {
    const fake = attemptDatabase();
    fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)!.status = status;

    await expect(publicationRepo.markPublicationPrOpen(fake.db, {
      publicationId: PUBLICATION_ID,
      branch: "seo/content-article",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId: CURRENT_ATTEMPT_ID,
    })).rejects.toThrow("not active");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.publication.branch).toBeNull();
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
  });

  it("opens the PR for the current started attempt and replays the identical PR idempotently", async () => {
    const fake = attemptDatabase();
    const input = {
      publicationId: PUBLICATION_ID,
      branch: "seo/content-article",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId: CURRENT_ATTEMPT_ID,
      response: { prNumber: 42 },
    };

    const marked = await publicationRepo.markPublicationPrOpen(fake.db, input);
    const replayed = await publicationRepo.markPublicationPrOpen(fake.db, input);

    expect(marked).toMatchObject({ status: "pr_open", branch: input.branch, prNumber: 42, commitSha: "commit-sha" });
    expect(replayed).toEqual(marked);
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)).toMatchObject({
      status: "succeeded",
      response: { prNumber: 42 },
    });
    expect(fake.writes).toEqual({ publications: 1, items: 0, attempts: 1 });
    await expect(publicationRepo.markPublicationPrOpen(fake.db, { ...input, prNumber: 43 }))
      .rejects.toThrow("PR changed");
    expect(fake.publication.prNumber).toBe(42);
    expect(fake.writes).toEqual({ publications: 1, items: 0, attempts: 1 });
  });

  it("rejects a stale PR callback without changing publication or attempt state", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.markPublicationPrOpen(fake.db, {
      publicationId: PUBLICATION_ID,
      branch: "seo/content-article",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId: STALE_ATTEMPT_ID,
    })).rejects.toThrow("stale");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.publication.branch).toBeNull();
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
  });

  it("rejects a PR callback whose attempt belongs to another publication", async () => {
    const fake = attemptDatabase();
    const foreignAttemptId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    fake.attempts.push({
      id: foreignAttemptId,
      publicationId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      workspaceId: ACTOR.workspaceId,
      attemptNo: 99,
      status: "started",
    });

    await expect(publicationRepo.markPublicationPrOpen(fake.db, {
      publicationId: PUBLICATION_ID,
      branch: "seo/content-article",
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      attemptId: foreignAttemptId,
    })).rejects.toThrow("attempt changed");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
  });

  it("rejects an attemptless failure while a publication attempt is still active", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      error: "Attemptless provider failure",
    })).rejects.toThrow("attempt");

    expect(fake.publication.status).toBe("publishing");
    expect(fake.item.status).toBe("publishing");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it.each(["verifying", "pr_open"] as const)("restores a legacy %s publication when no durable artifact or started attempt exists", async (status) => {
    const fake = attemptDatabase(status);
    for (const attempt of fake.attempts) attempt.status = "failed";

    await publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      error: "content_verify: durable release artifact is missing",
    });

    expect(fake.publication.status).toBe("failed");
    expect(fake.item.status).toBe("approved");
    expect(fake.writes).toEqual({ publications: 1, items: 1, attempts: 0 });
    expect(outboxMocks.enqueueNotificationOutbox).toHaveBeenCalledOnce();
  });

  it.each(["verifying", "pr_open"] as const)("still rejects an attemptless legacy %s failure while an attempt is active", async (status) => {
    const fake = attemptDatabase(status);

    await expect(publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      error: "content_verify: durable release artifact is missing",
    })).rejects.toThrow("attempt");

    expect(fake.publication.status).toBe(status);
    expect(fake.item.status).toBe("publishing");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("does not apply legacy reconciliation to a pr_open publication with a durable artifact", async () => {
    const fake = attemptDatabase("pr_open");
    for (const attempt of fake.attempts) attempt.status = "failed";
    Object.assign(fake.publication, { releaseArtifact: { schemaVersion: 1 } });

    await expect(publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      error: "content_verify: durable release artifact is missing",
    })).rejects.toThrow("requires an attempt");

    expect(fake.publication.status).toBe("pr_open");
    expect(fake.item.status).toBe("publishing");
    expect(fake.writes).toEqual({ publications: 0, items: 0, attempts: 0 });
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("rolls back the succeeded attempt when publication completion has a stale item revision", async () => {
    const fake = attemptDatabase("verifying");

    await expect(publicationRepo.markPublicationPublished(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 1,
      liveUrl: "https://site.test/articles/article/",
      commitSha: "commit-sha",
      attemptId: CURRENT_ATTEMPT_ID,
    })).rejects.toThrow(ContentConflictError);

    expect(fake.publication.status).toBe("verifying");
    expect(fake.item.status).toBe("publishing");
    expect(fake.item.revision).toBe(2);
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)?.status).toBe("started");
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("rolls back publication and attempt writes when the optimistic item CAS loses", async () => {
    const fake = attemptDatabase("verifying");
    fake.controls.failItemCas = true;

    await expect(publicationRepo.markPublicationPublished(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 2,
      liveUrl: "https://site.test/articles/article/",
      commitSha: "commit-sha",
      attemptId: CURRENT_ATTEMPT_ID,
    })).rejects.toThrow(ContentConflictError);

    expect(fake.publication.status).toBe("verifying");
    expect(fake.item.status).toBe("publishing");
    expect(fake.item.revision).toBe(2);
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)?.status).toBe("started");
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("rolls back a failed attempt when failure restoration has a stale item revision", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.markPublicationFailed(fake.db, {
      publicationId: PUBLICATION_ID,
      expectedItemRevision: 1,
      attemptId: CURRENT_ATTEMPT_ID,
      error: "Provider failed after the item changed",
    })).rejects.toThrow(ContentConflictError);

    expect(fake.publication.status).toBe("publishing");
    expect(fake.item.status).toBe("publishing");
    expect(fake.attempts.find((attempt) => attempt.id === CURRENT_ATTEMPT_ID)?.status).toBe("started");
    expect(outboxMocks.enqueueNotificationOutbox).not.toHaveBeenCalled();
  });

  it("rejects a standalone completion from a superseded attempt", async () => {
    const fake = attemptDatabase();

    await expect(publicationRepo.finishPublicationAttempt(fake.db, {
      publicationId: PUBLICATION_ID,
      attemptId: STALE_ATTEMPT_ID,
      status: "failed",
    })).rejects.toThrow("stale");

    expect(fake.writes.attempts).toBe(0);
  });
});

describe("publication failure restoration", () => {
  it("restores approved after publish failure but keeps rollback live state published", () => {
    expect(publicationFailureStatus("publish")).toBe("approved");
    expect(publicationFailureStatus("rollback")).toBe("published");
  });
});
