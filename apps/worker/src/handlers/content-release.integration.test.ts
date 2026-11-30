import { createHash, randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { articleToMdx, type ContentArticle } from "@seo/content";
import {
  ContentConflictError,
  contentHash,
  contentItems,
  contentSources,
  contentVersions,
  createDb,
  credentials,
  getContentDetail,
  markPublicationFailed,
  markPublicationPrOpen,
  markPublicationPublished,
  notificationOutbox,
  preparePublicationArtifact,
  projects,
  publicationAttempts,
  publications,
  publicationTargets,
  startPublicationAttempt,
  users,
  workspaces,
  type Actor,
  type DbHandle,
  type PublicationReleaseArtifact,
} from "@seo/db";
import { encryptSecret, parseMasterKey } from "@seo/shared";
import {
  createContentVerifyHandler,
  type ContentReleaseHandlerOptions,
} from "./content-release";
import type { ContentStore } from "./content-store";
import { createTestContext } from "./test-support";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const ADMIN_DATABASE_URL = process.env.TEST_DATABASE_ADMIN_URL;
const NOW = new Date("2026-11-26T10:00:00.000Z");
const LIVE_URL = "https://release.test/articles/seo-guide/";
const ARTICLE: ContentArticle = {
  title: "SEO guide",
  slug: "seo-guide",
  metaTitle: "SEO guide",
  metaDescription: "A practical guide to durable content releases.",
  intro: "This introduction explains the release process.",
  sections: [
    { heading: "Prepare", level: 2, paragraphs: ["Prepare the exact approved version."], bullets: ["Check the target"] },
    { heading: "Publish", level: 2, paragraphs: ["Open a pull request for the content."], bullets: [] },
    { heading: "Verify", level: 2, paragraphs: ["Verify the genuine live response."], bullets: [] },
  ],
  faq: [{ question: "Is a pull request live?", answer: "No, live verification is still required." }],
  keyPhrases: ["content release"],
  cta: null,
  notes: [],
  citations: [],
};

interface ItemFixture {
  itemId: string;
  versionId: string;
}

interface PublicationFixture extends ItemFixture {
  publicationId: string;
}

describe.skipIf(!DATABASE_URL)("content release repository and handler (PostgreSQL integration)", () => {
  let handle: DbHandle;
  let firstHandle: DbHandle;
  let secondHandle: DbHandle;
  let workspaceId: string;
  let userId: string;
  let projectId: string;
  let targetId: string;
  let actor: Actor;
  let setupFailed = false;

  beforeAll(async () => {
    workspaceId = randomUUID();
    userId = randomUUID();
    projectId = randomUUID();
    const credentialId = randomUUID();
    targetId = randomUUID();
    actor = { userId, workspaceId, role: "admin" };
    handle = createDb(DATABASE_URL!, { max: 4 });
    try {
      const key = parseMasterKey(Buffer.alloc(32).toString("base64"), 1);
      const encrypted = encryptSecret("integration-only-token", key);
      await handle.withSystem(async () => {
        await handle.db.transaction(async (tx) => {
          await tx.insert(workspaces).values({ id: workspaceId, name: "Publication integration" });
          await tx.insert(users).values({
            id: userId,
            workspaceId,
            email: `publication-${userId}@example.test`,
            name: "Publication integration",
          });
        });
      });
      await handle.withWorkspace(workspaceId, async () => {
        await handle.db.transaction(async (tx) => {
          await tx.insert(projects).values({
            id: projectId,
            workspaceId,
            ownerId: userId,
            name: "Publication integration",
            domain: `publication-${workspaceId}.example.test`,
          });
          await tx.insert(credentials).values({
            id: credentialId,
            workspaceId,
            projectId: null,
            scope: "workspace",
            provider: "github",
            kind: "static",
            status: "valid",
            ...encrypted,
          });
          await tx.insert(publicationTargets).values({
            id: targetId,
            workspaceId,
            projectId,
            name: "Production",
            adapter: "github_pr",
            repository: "owner/site",
            baseBranch: "main",
            contentPath: "content/articles",
            liveUrl: "https://release.test/articles/",
            credentialId,
            enabled: true,
          });
        });
      });
      firstHandle = createDb(DATABASE_URL!, { max: 1 });
      secondHandle = createDb(DATABASE_URL!, { max: 1 });
    } catch (error) {
      setupFailed = true;
      throw error;
    }
  }, 30_000);

  afterAll(async () => {
    if (!handle) return;
    let cleanupError: unknown;
    try {
      if (!setupFailed) {
        if (!ADMIN_DATABASE_URL) throw new Error("TEST_DATABASE_ADMIN_URL is required to clean immutable content versions");
        const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
        await admin.connect();
        try {
          await admin.query("BEGIN");
          await admin.query("ALTER TABLE public.content_versions DISABLE TRIGGER content_versions_immutable");
          await admin.query("UPDATE public.content_items SET draft_version_id = NULL, live_version_id = NULL WHERE workspace_id = $1", [workspaceId]);
          for (const table of [
            "notification_outbox", "publication_attempts", "publications", "content_sources",
            "content_reviews", "content_gate_results", "content_facts", "content_keyword_claims",
            "content_assets", "content_refresh_events", "content_versions", "content_items",
            "publication_targets", "credentials", "projects",
          ]) {
            await admin.query(`DELETE FROM public.${table} WHERE workspace_id = $1`, [workspaceId]);
          }
          await admin.query("ALTER TABLE public.content_versions ENABLE TRIGGER content_versions_immutable");
          await admin.query("DELETE FROM public.users WHERE workspace_id = $1", [workspaceId]);
          await admin.query("DELETE FROM public.workspaces WHERE id = $1", [workspaceId]);
          await admin.query("COMMIT");
        } catch (error) {
          await admin.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          await admin.end();
        }
      }
    } catch (error) {
      cleanupError = error;
    } finally {
      const closes = await Promise.allSettled([
        firstHandle?.close(),
        secondHandle?.close(),
        handle.close(),
      ]);
      const closeError = closes.find((result) => result.status === "rejected");
      if (!cleanupError && closeError?.status === "rejected") cleanupError = closeError.reason;
    }
    if (cleanupError && !setupFailed) throw cleanupError;
  }, 30_000);

  async function insertItem(status: "approved" | "publishing"): Promise<ItemFixture> {
    const itemId = randomUUID();
    const versionId = randomUUID();
    const slug = `item-${itemId}`;
    const article = { ...ARTICLE, slug };
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.insert(contentItems).values({
        id: itemId,
        workspaceId,
        projectId,
        slug,
        primaryUrl: LIVE_URL,
        ownerId: userId,
        status,
        revision: 2,
      });
      await handle.db.insert(contentVersions).values({
        id: versionId,
        workspaceId,
        itemId,
        versionNo: 1,
        stage: "fact_checked",
        content: article,
        metadata: {},
        contentHash: contentHash(article),
        schemaVersion: "content-article.v1",
        createdBy: userId,
        createdAt: NOW,
      });
      await handle.db.update(contentItems).set({ draftVersionId: versionId })
        .where(eq(contentItems.id, itemId));
    });
    return { itemId, versionId };
  }

  async function insertPublication(
    fixture: ItemFixture,
    status: "publishing" | "pr_open" | "verifying" = "publishing",
    releaseArtifact: PublicationReleaseArtifact | null = null,
  ): Promise<PublicationFixture> {
    const publicationId = randomUUID();
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.insert(publications).values({
        id: publicationId,
        workspaceId,
        itemId: fixture.itemId,
        targetId,
        versionId: fixture.versionId,
        operation: "publish",
        status,
        branch: status === "publishing" ? null : `seo/content-${publicationId}`,
        prNumber: status === "publishing" ? null : 42,
        prUrl: status === "publishing" ? null : "https://github.test/owner/site/pull/42",
        commitSha: status === "publishing" ? null : "commit-sha",
        idempotencyKey: `integration:${publicationId}`,
        requestedBy: userId,
        releaseArtifact,
        createdAt: NOW,
        updatedAt: NOW,
      });
    });
    return { ...fixture, publicationId };
  }

  async function insertAttempt(publicationId: string, attemptNo = 1, status: "started" | "failed" = "started") {
    const attemptId = randomUUID();
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.insert(publicationAttempts).values({
        id: attemptId,
        workspaceId,
        publicationId,
        attemptNo,
        status,
        request: {},
        response: {},
        startedAt: NOW,
        finishedAt: status === "started" ? null : NOW,
      });
    });
    return attemptId;
  }

  async function readState(publicationId: string) {
    return handle.withWorkspace(workspaceId, async () => {
      const [publication] = await handle.db.select().from(publications).where(eq(publications.id, publicationId));
      const [item] = await handle.db.select().from(contentItems).where(eq(contentItems.id, publication!.itemId));
      const attempts = await handle.db.select().from(publicationAttempts)
        .where(eq(publicationAttempts.publicationId, publicationId)).orderBy(asc(publicationAttempts.attemptNo));
      const events = await handle.db.select().from(notificationOutbox)
        .where(eq(notificationOutbox.aggregateId, publicationId));
      return { publication: publication!, item: item!, attempts, events };
    });
  }

  function artifactFor(fixture: PublicationFixture): PublicationReleaseArtifact {
    const mdx = articleToMdx(ARTICLE, [], { publishedAt: NOW.toISOString(), canonicalUrl: LIVE_URL });
    return {
      schemaVersion: 1,
      operation: "publish",
      itemId: fixture.itemId,
      versionId: fixture.versionId,
      targetId,
      contentPath: "content/articles",
      filePath: "content/articles/seo-guide.mdx",
      repository: "owner/site",
      baseBranch: "main",
      targetLiveUrl: "https://release.test/articles/",
      canonicalUrl: LIVE_URL,
      contentHash: contentHash(ARTICLE),
      mdxSha256: createHash("sha256").update(mdx).digest("hex"),
      publishedAt: NOW.toISOString(),
      mdx,
    };
  }

  it("renders identical source bytes on two connections when upsert timestamps tie", async () => {
    const fixture = await insertItem("approved");
    const rows = await handle.withWorkspace(workspaceId, async () => {
      // Insert in reverse UUID order with tied timestamps. Without the explicit
      // ORDER BY created_at, id, a heap/insertion-order scan returns source-b
      // first and the exact-ID assertions below fail.
      await handle.db.insert(contentSources).values([
        {
          id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          workspaceId,
          itemId: fixture.itemId,
          externalRef: "source-b",
          url: "https://source.test/b",
          title: "Source B",
          excerpt: "Evidence B",
          createdAt: NOW,
        },
        {
          id: "00000000-0000-4000-8000-000000000000",
          workspaceId,
          itemId: fixture.itemId,
          externalRef: "source-a",
          url: "https://source.test/a",
          title: "Source A",
          excerpt: "Evidence A",
          createdAt: NOW,
        },
      ]);
      return handle.db.select({
        id: contentSources.id,
        externalRef: contentSources.externalRef,
        createdAt: contentSources.createdAt,
      }).from(contentSources).where(eq(contentSources.itemId, fixture.itemId));
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.externalRef).sort()).toEqual(["source-a", "source-b"]);
    expect(new Set(rows.map((row) => row.createdAt.getTime())).size).toBe(1);

    const render = (detail: Awaited<ReturnType<typeof getContentDetail>>) => articleToMdx(ARTICLE, detail.sources.map((source) => ({
      id: source.externalRef,
      url: source.url,
      title: source.title,
      excerpt: source.excerpt,
      ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
      ...(source.checkedAt ? { checkedAt: source.checkedAt.toISOString() } : {}),
      ...(source.license ? { license: source.license } : {}),
    })), { publishedAt: NOW.toISOString(), canonicalUrl: LIVE_URL });

    const [first, second] = await Promise.all([
      firstHandle.withWorkspace(workspaceId, () => getContentDetail(firstHandle.db, actor, fixture.itemId)),
      secondHandle.withWorkspace(workspaceId, () => getContentDetail(secondHandle.db, actor, fixture.itemId)),
    ]);
    const expectedIds = rows.map((row) => row.id).sort();

    expect(first.sources.map((source) => source.id)).toEqual(expectedIds);
    expect(second.sources.map((source) => source.id)).toEqual(expectedIds);
    expect(render(first)).toBe(render(second));
  });

  it("blocks a second connection on the publication row lock and keeps the artifact immutable", async () => {
    const fixture = await insertPublication(await insertItem("publishing"));
    const artifact = artifactFor(fixture);
    let releaseLock!: () => void;
    let reportLocked!: () => void;
    const lockGate = new Promise<void>((resolve) => { releaseLock = resolve; });
    const locked = new Promise<void>((resolve) => { reportLocked = resolve; });
    const locking = firstHandle.withWorkspace(workspaceId, () => firstHandle.db.transaction(async (tx) => {
      await tx.select().from(publications).where(eq(publications.id, fixture.publicationId)).for("update");
      reportLocked();
      await lockGate;
    }));
    await locked;
    let settled = false;
    const preparing = secondHandle.withWorkspace(workspaceId, () => preparePublicationArtifact(secondHandle.db, {
      publicationId: fixture.publicationId,
      artifact,
    }));
    preparing.then(() => { settled = true; }, () => { settled = true; });

    try {
      await vi.waitFor(async () => {
        const result = await handle.withSystem(() => handle.pool.query<{ count: number }>(`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query LIKE '%from "publications"%'
            AND query LIKE '%for update%'
        `));
        expect(result.rows[0]?.count).toBeGreaterThan(0);
      }, { timeout: 5_000 });
      expect(settled).toBe(false);
    } finally {
      releaseLock();
    }
    await locking;
    await expect(preparing).resolves.toEqual(artifact);

    await expect(secondHandle.withWorkspace(workspaceId, () => preparePublicationArtifact(secondHandle.db, {
      publicationId: fixture.publicationId,
      artifact: { ...artifact, publishedAt: "2026-11-26T10:05:00.000Z" },
    }))).rejects.toThrow("immutable");
    expect((await readState(fixture.publicationId)).publication.releaseArtifact).toEqual(artifact);
  });

  it("serializes competing attempt starts and fences the superseded callback on two connections", async () => {
    const fixture = await insertPublication(await insertItem("publishing"));
    const [first, second] = await Promise.all([
      firstHandle.withWorkspace(workspaceId, () => startPublicationAttempt(firstHandle.db, {
        publicationId: fixture.publicationId,
        request: { connection: "first" },
        now: NOW,
      })),
      secondHandle.withWorkspace(workspaceId, () => startPublicationAttempt(secondHandle.db, {
        publicationId: fixture.publicationId,
        request: { connection: "second" },
        now: new Date(NOW.getTime() + 1_000),
      })),
    ]);
    expect([first.attemptNo, second.attemptNo].sort((left, right) => left - right)).toEqual([1, 2]);
    const attempts = (await readState(fixture.publicationId)).attempts;
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual(["failed", "started"]);
    const current = attempts.find((attempt) => attempt.status === "started")!;
    const stale = attempts.find((attempt) => attempt.status === "failed")!;

    const [staleResult, currentResult] = await Promise.allSettled([
      firstHandle.withWorkspace(workspaceId, () => markPublicationFailed(firstHandle.db, {
        publicationId: fixture.publicationId,
        expectedItemRevision: 2,
        attemptId: stale.id,
        error: "stale provider failure",
      })),
      secondHandle.withWorkspace(workspaceId, () => markPublicationPrOpen(secondHandle.db, {
        publicationId: fixture.publicationId,
        attemptId: current.id,
        branch: `seo/content-${fixture.publicationId}`,
        prNumber: 42,
        prUrl: "https://github.test/owner/site/pull/42",
        commitSha: "commit-sha",
      })),
    ]);

    expect(staleResult.status).toBe("rejected");
    expect(currentResult.status).toBe("fulfilled");
    const state = await readState(fixture.publicationId);
    expect(state.publication.status).toBe("pr_open");
    expect(state.attempts.find((attempt) => attempt.id === stale.id)?.status).toBe("failed");
    expect(state.attempts.find((attempt) => attempt.id === current.id)?.status).toBe("succeeded");
    expect(state.events).toEqual([]);
  });

  it("rolls back the succeeded attempt when PostgreSQL observes a stale item revision", async () => {
    const fixture = await insertPublication(await insertItem("publishing"), "verifying");
    const attemptId = await insertAttempt(fixture.publicationId);

    await expect(handle.withWorkspace(workspaceId, () => markPublicationPublished(handle.db, {
      publicationId: fixture.publicationId,
      expectedItemRevision: 1,
      liveUrl: LIVE_URL,
      commitSha: "commit-sha",
      attemptId,
    }))).rejects.toBeInstanceOf(ContentConflictError);

    const state = await readState(fixture.publicationId);
    expect(state.publication.status).toBe("verifying");
    expect(state.item.status).toBe("publishing");
    expect(state.item.revision).toBe(2);
    expect(state.attempts[0]).toMatchObject({ id: attemptId, status: "started", finishedAt: null });
    expect(state.events).toEqual([]);
  });

  async function runLegacyVerification(withStartedAttempt: boolean) {
    const fixture = await insertPublication(await insertItem("publishing"), "pr_open");
    if (withStartedAttempt) await insertAttempt(fixture.publicationId);
    const readPullRequest = vi.fn(async () => ({
      state: "closed" as const,
      merged: true,
      branch: `seo/content-${fixture.publicationId}`,
      baseBranch: "main",
      headSha: "commit-sha",
      baseCommitSha: "base-sha",
      baseReady: true,
    }));
    const transport = vi.fn();
    const contentStore: ContentStore = {
      async withRun(_runId, operation) {
        return operation({
          db: handle.db,
          actor,
          projectId,
          manifest: { contentArtifacts: { itemId: fixture.itemId } },
        });
      },
    };
    const options = {
      contentStore,
      now: () => NOW,
      readPullRequest,
      transport,
    } as ContentReleaseHandlerOptions;
    const { ctx } = createTestContext({
      kind: "content_verify",
      payload: {
        contentId: fixture.itemId,
        versionId: fixture.versionId,
        targetId,
        publicationId: fixture.publicationId,
      },
      manifest: { contentArtifacts: { itemId: fixture.itemId } },
    });

    await expect(handle.withWorkspace(workspaceId, () => createContentVerifyHandler(options).handle(ctx)))
      .rejects.toMatchObject({ code: "validation" });
    expect(readPullRequest).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    return readState(fixture.publicationId);
  }

  it("restores a legacy pr_open item to approved through the real verify handler repository path", async () => {
    const state = await runLegacyVerification(false);

    expect(state.publication.status).toBe("failed");
    expect(state.item.status).toBe("approved");
    expect(state.item.revision).toBe(3);
    expect(state.attempts).toEqual([]);
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ eventType: "content.publication_failed", status: "pending" });
  });

  it("keeps a legacy pr_open item publishing when the real handler cannot fail an active started attempt", async () => {
    const state = await runLegacyVerification(true);

    expect(state.publication.status).toBe("pr_open");
    expect(state.item.status).toBe("publishing");
    expect(state.item.revision).toBe(2);
    expect(state.attempts).toHaveLength(1);
    expect(state.attempts[0]).toMatchObject({ status: "started", finishedAt: null });
    expect(state.events).toEqual([]);
  });
});
