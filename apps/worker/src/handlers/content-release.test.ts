import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { articleToMdx, type ContentArticle } from "@seo/content";
import { CrawlFetchError, type Transport, type TransportResponse } from "@seo/crawler";
import type { GithubPrInput, GithubPrOptions } from "@seo/integrations";
import { ContentConflictError, ContentValidationError, type Database, type PublicationContext } from "@seo/db";
import type { JobKind } from "@seo/shared";
import type { ContentStore } from "./content-store";
import {
  createContentPublishHandler,
  createContentRollbackHandler,
  createContentVerifyHandler,
  verifyLivePublication,
  type ContentReleaseHandlerOptions,
} from "./content-release";
import { createTestContext } from "./test-support";

const dbMocks = vi.hoisted(() => ({
  createPublication: vi.fn(),
  getContentDetail: vi.fn(),
  getContentItem: vi.fn(),
  getContentVersion: vi.fn(),
  getPublicationContext: vi.fn(),
  markPublicationFailed: vi.fn(),
  markPublicationPrOpen: vi.fn(),
  markPublicationPublished: vi.fn(),
  markPublicationVerifying: vi.fn(),
  preparePublicationArtifact: vi.fn(),
  finishPublicationAttempt: vi.fn(),
  restartPublication: vi.fn(),
  startPublicationAttempt: vi.fn(),
  withPublicationCredential: vi.fn(),
}));

vi.mock("@seo/db", async () => {
  const { createHash } = await import("node:crypto");
  class ContentConflictError extends Error {}
  class ContentValidationError extends Error {}
  class NotFoundError extends Error {}
  return {
    ...dbMocks,
    ContentConflictError,
    ContentValidationError,
    NotFoundError,
    contentHash: (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex"),
  };
});

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const PREVIOUS_VERSION_ID = "33333333-3333-4333-8333-333333333333";
const TARGET_ID = "44444444-4444-4444-8444-444444444444";
const PUBLICATION_ID = "55555555-5555-4555-8555-555555555555";
const ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";
const ACTOR = { userId: "77777777-7777-4777-8777-777777777777", workspaceId: "88888888-8888-4888-8888-888888888888", role: "admin" as const };
const NOW = new Date("2026-11-26T10:00:00.000Z");
const LIVE_URL = "https://release.test/articles/seo-guide/";
const PUBLIC_RESOLVE = async () => ["93.184.216.34"];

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

const RELEASE_MDX = articleToMdx(ARTICLE, [], { publishedAt: NOW.toISOString(), canonicalUrl: LIVE_URL });

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const VERSION = {
  id: VERSION_ID,
  workspaceId: ACTOR.workspaceId,
  itemId: ITEM_ID,
  versionNo: 4,
  stage: "fact_checked",
  content: ARTICLE,
  metadata: {},
  contentHash: stableHash(ARTICLE),
  schemaVersion: "content-article.v1",
  promptVersion: null,
  model: null,
  parentVersionId: null,
  runId: null,
  createdBy: ACTOR.userId,
  createdAt: NOW,
};

const TARGET = {
  id: TARGET_ID,
  workspaceId: ACTOR.workspaceId,
  projectId: "99999999-9999-4999-8999-999999999999",
  name: "Production",
  adapter: "github_pr",
  repository: "owner/site",
  baseBranch: "main",
  contentPath: "content/articles",
  liveUrl: "https://release.test/articles/",
  credentialId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
};

function item(status: string, revision = 2) {
  return {
    id: ITEM_ID,
    workspaceId: ACTOR.workspaceId,
    projectId: TARGET.projectId,
    kind: "article",
    language: "ru",
    slug: ARTICLE.slug,
    primaryUrl: LIVE_URL,
    ownerId: ACTOR.userId,
    status,
    revision,
    draftVersionId: VERSION_ID,
    liveVersionId: status === "published" ? PREVIOUS_VERSION_ID : null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function publication(status: string, operation: "publish" | "rollback" = "publish") {
  return {
    id: PUBLICATION_ID,
    workspaceId: ACTOR.workspaceId,
    itemId: ITEM_ID,
    targetId: TARGET_ID,
    versionId: VERSION_ID,
    operation,
    status,
    branch: status === "publishing" ? null : `seo/content-${PUBLICATION_ID}`,
    prNumber: status === "publishing" ? null : 42,
    prUrl: status === "publishing" ? null : "https://github.test/owner/site/pull/42",
    commitSha: status === "publishing" ? null : "commit-sha",
    liveVerifiedAt: null,
    idempotencyKey: `content:${operation}:${VERSION_ID}:${TARGET_ID}`,
    requestedBy: ACTOR.userId,
    error: null,
    createdAt: NOW,
    updatedAt: NOW,
    publishedAt: null,
    releaseArtifact: null,
  };
}

function releaseArtifact(operation: "publish" | "rollback" = "publish") {
  return {
    schemaVersion: 1,
    operation,
    itemId: ITEM_ID,
    versionId: VERSION_ID,
    targetId: TARGET_ID,
    contentPath: TARGET.contentPath,
    filePath: `${TARGET.contentPath}/${ARTICLE.slug}.mdx`,
    repository: TARGET.repository,
    baseBranch: TARGET.baseBranch,
    targetLiveUrl: TARGET.liveUrl,
    canonicalUrl: LIVE_URL,
    contentHash: stableHash(ARTICLE),
    mdxSha256: createHash("sha256").update(RELEASE_MDX).digest("hex"),
    publishedAt: NOW.toISOString(),
    mdx: RELEASE_MDX,
  };
}

function releaseContext(status: string, operation: "publish" | "rollback" = "publish", itemStatus = "publishing", storedArtifact: Record<string, unknown> | null = ["pr_open", "verifying"].includes(status) ? releaseArtifact(operation) : null): PublicationContext {
  return {
    publication: { ...publication(status, operation), releaseArtifact: storedArtifact },
    item: item(itemStatus),
    target: TARGET,
    version: VERSION,
  } as PublicationContext;
}

function html(article: ContentArticle = ARTICLE): string {
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<html><head><title>${escape(article.title)}</title><meta name="description" content="${escape(article.metaDescription)}"><link rel="canonical" href="${LIVE_URL}"></head><body><h1>${escape(article.title)}</h1><p>${escape(article.intro)}</p>${article.sections.map((section) => `<h2>${escape(section.heading)}</h2>${section.paragraphs.map((paragraph) => `<p>${escape(paragraph)}</p>`).join("")}${section.bullets.map((bullet) => `<p>${escape(bullet)}</p>`).join("")}`).join("")}${article.faq.length > 0 ? "<h2>FAQ</h2>" : ""}${article.faq.map((faq) => `<h3>${escape(faq.question)}</h3><p>${escape(faq.answer)}</p>`).join("")}</body></html>`;
}

function transportResponse(status: number, headers: Record<string, string>, body = ""): TransportResponse {
  return { status, headers, body: Buffer.from(body), truncated: false, ttfbMs: 1 };
}

function pageTransport(page: (url: string) => TransportResponse): Transport {
  return vi.fn(async (url: string) => page(url));
}

type PullStatus = {
  state: "open" | "closed";
  merged: boolean;
  branch: string;
  baseBranch: string;
  headSha: string;
  baseCommitSha: string | null;
  baseReady: boolean;
};

type TestReleaseOptions = Partial<ContentReleaseHandlerOptions> & {
  readPullRequest?: (
    input: { prNumber: number; branch: string; baseBranch: string; files?: readonly { path: string; content: string }[]; legacyFilePath?: string; commitSha?: string },
    options: GithubPrOptions,
  ) => Promise<PullStatus>;
};

function mergedStatus(overrides: Partial<PullStatus> = {}): PullStatus {
  return {
    state: "closed",
    merged: true,
    branch: `seo/content-${PUBLICATION_ID}`,
    baseBranch: "main",
    headSha: "commit-sha",
    baseCommitSha: "base-sha",
    baseReady: true,
    ...overrides,
  };
}

function releaseOptions(overrides: TestReleaseOptions = {}): ContentReleaseHandlerOptions {
  const resolveCredential = vi.fn(async (_input: unknown, useToken: (token: string) => Promise<unknown>) => useToken("secret-token"));
  const contentStore: ContentStore = {
    async withRun(_runId, operation) {
      return operation({
        db: {} as Database,
        actor: ACTOR,
        projectId: TARGET.projectId,
        manifest: { contentArtifacts: { itemId: ITEM_ID } },
      });
    },
  };
  return {
    contentStore,
    now: () => NOW,
    resolveHost: PUBLIC_RESOLVE,
    resolveCredential: resolveCredential as ContentReleaseHandlerOptions["resolveCredential"],
    openPullRequest: vi.fn(async (_input: GithubPrInput, _options: GithubPrOptions) => ({
      branch: `seo/content-${PUBLICATION_ID}`,
      prNumber: 42,
      prUrl: "https://github.test/owner/site/pull/42",
      commitSha: "commit-sha",
      baseBranch: "main",
    })),
    readPullRequest: vi.fn(async () => ({
      state: "closed",
      merged: true,
      branch: `seo/content-${PUBLICATION_ID}`,
      baseBranch: "main",
      headSha: "commit-sha",
      baseCommitSha: "base-sha",
      baseReady: true,
    })),
    ...overrides,
  } as ContentReleaseHandlerOptions;
}

function jobContext(kind: JobKind, payload: Record<string, unknown>) {
  const { ctx } = createTestContext({
    kind,
    payload,
    manifest: { contentArtifacts: { itemId: ITEM_ID } },
  });
  const enqueueUnit = vi.fn(async () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  ctx.queue.getBilling = vi.fn(async () => ({
    runId: ctx.job.runId,
    initiatedBy: ACTOR.userId,
    creditDate: "2026-11-26",
    dailyLimit: 100,
    status: "running" as const,
  }));
  ctx.queue.enqueueUnit = enqueueUnit;
  return { ctx, enqueueUnit };
}

describe("live publication verification", () => {
  it("rejects DNS answers that resolve to a blocked address before transport", async () => {
    const transport = vi.fn(async () => transportResponse(200, { "content-type": "text/html" }, html()));
    await expect(verifyLivePublication({
      url: LIVE_URL,
      article: ARTICLE,
      resolveHost: async () => ["127.0.0.1"],
      transport,
    })).rejects.toThrow("blocked address");
    expect(transport).not.toHaveBeenCalled();
  });

  it("revalidates a redirect and rejects an internal destination", async () => {
    const transport = vi.fn(async (url: string) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(302, { location: "http://127.0.0.1/admin" }));
    await expect(verifyLivePublication({
      url: LIVE_URL,
      article: ARTICLE,
      transport,
      resolveHost: async () => ["93.184.216.34"],
    })).rejects.toThrow(/Blocked IP literal|ssrf/);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("checks robots before requesting the article", async () => {
    const transport = vi.fn(async (url: string) => url.endsWith("/robots.txt")
      ? transportResponse(200, { "content-type": "text/plain" }, "User-agent: *\nDisallow: /articles/")
      : transportResponse(200, { "content-type": "text/html" }, html()));
    await expect(verifyLivePublication({ url: LIVE_URL, article: ARTICLE, transport, resolveHost: PUBLIC_RESOLVE })).rejects.toThrow("disallowed by robots");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith("https://release.test/robots.txt", expect.any(Object));
  });

  it("checks robots for a redirect destination before requesting it", async () => {
    const transport = vi.fn(async (url: string) => {
      if (url.endsWith("/robots.txt")) return transportResponse(200, { "content-type": "text/plain" }, "User-agent: *\nDisallow: /blocked/");
      if (url === LIVE_URL) return transportResponse(302, { location: "https://release.test/blocked/" });
      throw new Error(`blocked destination was requested: ${url}`);
    });
    await expect(verifyLivePublication({ url: LIVE_URL, article: ARTICLE, transport, resolveHost: PUBLIC_RESOLVE })).rejects.toThrow("disallowed by robots");
    expect(transport.mock.calls.map(([url]) => url)).toEqual(["https://release.test/robots.txt", LIVE_URL]);
  });

  it("accepts a genuine matching page, pins DNS and records equal content digests", async () => {
    const transport = pageTransport((url) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(200, { "content-type": "text/html; charset=utf-8" }, html()));
    const result = await verifyLivePublication({
      url: LIVE_URL,
      article: ARTICLE,
      transport,
      resolveHost: async () => ["93.184.216.34"],
    });
    expect(result.liveUrl).toBe(LIVE_URL);
    expect(result.renderedContentDigest).toBe(result.expectedContentDigest);
    expect(transport).toHaveBeenCalledWith(LIVE_URL, expect.objectContaining({ pinnedAddress: "93.184.216.34" }));
  });

  it("normalizes yo in article text the same way as extracted page facts", async () => {
    const article = { ...ARTICLE, intro: "Ёжик explains the durable release process." };
    const transport = pageTransport((url) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(200, { "content-type": "text/html" }, html(article)));
    const result = await verifyLivePublication({ url: LIVE_URL, article, transport, resolveHost: PUBLIC_RESOLVE });
    expect(result.renderedContentDigest).toBe(result.expectedContentDigest);
  });

  it("rejects a live page whose body does not match the exact version", async () => {
    const changed = { ...ARTICLE, intro: "This is stale content from another version." };
    const transport = pageTransport((url) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(200, { "content-type": "text/html" }, html(changed)));
    await expect(verifyLivePublication({ url: LIVE_URL, article: ARTICLE, transport, resolveHost: PUBLIC_RESOLVE })).rejects.toThrow("rendered content does not match");
  });
});

describe("content release handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.preparePublicationArtifact.mockImplementation(async (_db: unknown, input: { artifact: unknown }) => input.artifact);
    dbMocks.finishPublicationAttempt.mockResolvedValue(undefined);
  });

  it("returns the existing PR-open publication and only enqueues verification on repeat publish", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("pr_open"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_publish", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      operation: "publish",
    });

    await createContentPublishHandler(options).handle(ctx);

    expect(options.openPullRequest).not.toHaveBeenCalled();
    expect(dbMocks.createPublication).toHaveBeenCalledTimes(1);
    expect(dbMocks.markPublicationVerifying).not.toHaveBeenCalled();
    expect(enqueueUnit).toHaveBeenCalledWith(expect.objectContaining({
      kind: "content_verify",
      dependsOn: [ctx.job.id],
      idempotencyKey: `content:verify:${PUBLICATION_ID}`,
      payload: { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID, publicationId: PUBLICATION_ID },
    }));
  });

  it("returns immediately when the exact version and target were already published", async () => {
    const publishedItem = { ...item("published", 3), liveVersionId: VERSION_ID };
    dbMocks.getContentItem.mockResolvedValue(publishedItem);
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("published"), itemRevision: 3 });
    dbMocks.getPublicationContext.mockResolvedValue({ ...releaseContext("published", "publish", "published"), item: publishedItem });
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_publish", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
    });

    await expect(createContentPublishHandler(options).handle(ctx)).resolves.toEqual({ completeness: 1 });
    expect(options.openPullRequest).not.toHaveBeenCalled();
    expect(options.resolveCredential).not.toHaveBeenCalled();
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("opens a deterministic PR only after the exact MDX artifact is durably prepared", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing"));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPrOpen.mockResolvedValue(publication("pr_open"));
    const expectedMdx = articleToMdx(ARTICLE, [], { publishedAt: NOW.toISOString(), canonicalUrl: LIVE_URL });
    const expectedArtifact = { ...releaseArtifact(), mdx: expectedMdx, mdxSha256: createHash("sha256").update(expectedMdx).digest("hex") };
    let commitArtifact!: (artifact: Record<string, unknown>) => void;
    const prepared = new Promise<Record<string, unknown>>((resolve) => { commitArtifact = resolve; });
    dbMocks.preparePublicationArtifact.mockImplementation(async () => prepared);
    const options = releaseOptions();
    const { ctx } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    const handling = createContentPublishHandler(options).handle(ctx);
    await vi.waitFor(() => expect(dbMocks.preparePublicationArtifact).toHaveBeenCalledTimes(1));
    expect(options.openPullRequest).not.toHaveBeenCalled();
    commitArtifact(expectedArtifact);
    await handling;

    expect(options.resolveCredential).toHaveBeenCalledTimes(1);
    const calls = vi.mocked(options.openPullRequest!).mock.calls;
    expect(calls[0]?.[0]).toMatchObject({
      publicationId: PUBLICATION_ID,
      files: [{ path: "content/articles/seo-guide.mdx", content: expectedMdx }],
    });
    expect(calls[0]?.[1]).toMatchObject({
      token: "secret-token",
      repository: TARGET.repository,
      baseBranch: "main",
      contentPath: TARGET.contentPath,
    });
    expect(JSON.stringify(dbMocks.startPublicationAttempt.mock.calls[0]?.[1]?.request)).not.toContain("secret-token");
    expect(dbMocks.preparePublicationArtifact).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publicationId: PUBLICATION_ID,
        artifact: expectedArtifact,
      }),
    );
    expect(dbMocks.markPublicationVerifying).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationPrOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, attemptId: ATTEMPT_ID, prNumber: 42 }),
    );
  });

  it("builds identical artifact inputs for concurrent retries with different clocks", async () => {
    const later = new Date("2026-11-26T10:05:00.000Z");
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing"));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPrOpen.mockResolvedValue(publication("pr_open"));
    const artifacts: Array<Record<string, unknown>> = [];
    dbMocks.preparePublicationArtifact.mockImplementation(async (_db: unknown, input: { artifact: Record<string, unknown> }) => {
      artifacts.push(input.artifact);
      return input.artifact;
    });
    const payload = { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID };
    const first = jobContext("content_publish", payload);
    const second = jobContext("content_publish", payload);

    await Promise.all([
      createContentPublishHandler(releaseOptions({ now: () => NOW })).handle(first.ctx),
      createContentPublishHandler(releaseOptions({ now: () => later })).handle(second.ctx),
    ]);

    expect(artifacts).toHaveLength(2);
    expect(artifacts[0]).toEqual(artifacts[1]);
    expect(artifacts.map((artifact) => artifact.publishedAt)).toEqual([NOW.toISOString(), NOW.toISOString()]);
  });

  it("enqueues verification only after the durable pr_open mark commits", async () => {
    const persistedArtifact = releaseArtifact();
    let status = "publishing";
    let commitMark!: () => void;
    const markGate = new Promise<void>((resolve) => { commitMark = resolve; });
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({
      publication: { ...publication("publishing"), releaseArtifact: persistedArtifact },
      itemRevision: 2,
    });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing", "publish", "publishing", persistedArtifact));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPrOpen.mockImplementation(async () => {
      await markGate;
      status = "pr_open";
      return { ...publication("pr_open"), releaseArtifact: persistedArtifact };
    });
    const { ctx, enqueueUnit } = jobContext("content_publish", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
    });
    let statusAtEnqueue: string | undefined;
    enqueueUnit.mockImplementation(async () => {
      statusAtEnqueue = status;
      return "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    });

    const handling = createContentPublishHandler(releaseOptions()).handle(ctx);
    await vi.waitFor(() => expect(dbMocks.markPublicationPrOpen).toHaveBeenCalledTimes(1));
    const statusWhileMarkPending = status;
    const enqueuesWhileMarkPending = enqueueUnit.mock.calls.length;

    commitMark();
    await handling;

    expect(statusWhileMarkPending).toBe("publishing");
    expect(enqueuesWhileMarkPending).toBe(0);
    expect(status).toBe("pr_open");
    expect(statusAtEnqueue).toBe("pr_open");
    expect(enqueueUnit).toHaveBeenCalledTimes(1);
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
  });

  it("does not enqueue verification when the durable pr_open mark fails", async () => {
    const persistedArtifact = releaseArtifact();
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({
      publication: { ...publication("publishing"), releaseArtifact: persistedArtifact },
      itemRevision: 2,
    });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing", "publish", "publishing", persistedArtifact));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPrOpen.mockRejectedValue(new ContentConflictError("durable PR mark failed"));
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const { ctx, enqueueUnit } = jobContext("content_publish", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
    });

    await expect(createContentPublishHandler(releaseOptions()).handle(ctx)).rejects.toMatchObject({ code: "validation" });

    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publicationId: PUBLICATION_ID,
        expectedItemRevision: 2,
        attemptId: ATTEMPT_ID,
        error: "durable PR mark failed",
      }),
    );
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("reuses the exact persisted MDX and timestamp after a failed external attempt", async () => {
    const persistedMdx = "# Durable release render\n\nThese exact bytes were committed before the provider attempt.\n";
    const persistedArtifact = {
      ...releaseArtifact(),
      mdx: persistedMdx,
      mdxSha256: createHash("sha256").update(persistedMdx).digest("hex"),
    };
    const later = new Date("2026-11-27T12:00:00.000Z");
    const changedSources = [{
      id: "source-two",
      url: "https://source.test/two",
      title: "Changed source",
      excerpt: "Changed evidence",
    }];
    const rebuiltMdx = articleToMdx(ARTICLE, changedSources, { publishedAt: later.toISOString(), canonicalUrl: LIVE_URL });
    expect(persistedMdx).not.toBe(rebuiltMdx);

    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication
      .mockResolvedValueOnce({ publication: { ...publication("publishing"), releaseArtifact: persistedArtifact }, itemRevision: 2 })
      .mockResolvedValueOnce({ publication: { ...publication("failed"), releaseArtifact: persistedArtifact }, itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing", "publish", "publishing", persistedArtifact));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [{
      externalRef: "source-two",
      url: "https://source.test/two",
      title: "Changed source",
      excerpt: "Changed evidence",
      publishedAt: null,
      checkedAt: later,
      license: null,
    }] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    dbMocks.restartPublication.mockResolvedValue({
      publication: { ...publication("publishing"), releaseArtifact: persistedArtifact },
      itemRevision: 3,
    });
    dbMocks.markPublicationPrOpen.mockResolvedValue({ ...publication("pr_open"), releaseArtifact: persistedArtifact });
    const open = vi.fn()
      .mockRejectedValueOnce(new Error("GitHub unavailable"))
      .mockResolvedValueOnce({
        branch: `seo/content-${PUBLICATION_ID}`,
        prNumber: 42,
        prUrl: "https://github.test/owner/site/pull/42",
        commitSha: "commit-sha",
        baseBranch: "main",
      });
    const payload = { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID };
    const first = jobContext("content_publish", payload);
    await expect(createContentPublishHandler(releaseOptions({ openPullRequest: open })).handle(first.ctx))
      .rejects.toMatchObject({ code: "provider_error" });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("failed", "publish", "approved", persistedArtifact));

    const second = jobContext("content_publish", payload);
    await createContentPublishHandler(releaseOptions({ openPullRequest: open, now: () => later })).handle(second.ctx);

    expect(open.mock.calls[0]?.[0].files).toEqual([{ path: persistedArtifact.filePath, content: persistedMdx }]);
    expect(open.mock.calls[1]?.[0].files).toEqual([{ path: persistedArtifact.filePath, content: persistedMdx }]);
    expect(dbMocks.startPublicationAttempt.mock.calls.map(([, input]) => input.request.mdxSha256)).toEqual([
      persistedArtifact.mdxSha256,
      persistedArtifact.mdxSha256,
    ]);
    expect(dbMocks.markPublicationPrOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, attemptId: ATTEMPT_ID, prNumber: 42 }),
    );
    expect(dbMocks.getContentDetail).not.toHaveBeenCalled();
    expect(dbMocks.preparePublicationArtifact).not.toHaveBeenCalled();
  });

  it("treats only the stable verification-key unique violation as an already-enqueued job", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("pr_open"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    const { ctx, enqueueUnit } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });
    enqueueUnit.mockRejectedValueOnce(Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "jobs_run_idempotency_uq",
    }));

    await expect(createContentPublishHandler(releaseOptions()).handle(ctx)).resolves.toEqual({ completeness: 1 });
  });

  it("does not hide a different queue uniqueness violation", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("pr_open"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    const { ctx, enqueueUnit } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });
    enqueueUnit.mockRejectedValueOnce(Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "another_unique_constraint",
    }));

    await expect(createContentPublishHandler(releaseOptions()).handle(ctx)).rejects.toMatchObject({
      name: "Error",
      code: "23505",
    });
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
  });

  it("propagates the repository rejection for a version that is not the exact current draft", async () => {
    dbMocks.getContentItem.mockResolvedValue({ ...item("approved"), draftVersionId: PREVIOUS_VERSION_ID });
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockRejectedValue(new ContentConflictError("Only the current approved fact-checked version can be published"));
    const { ctx } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    await expect(createContentPublishHandler(releaseOptions()).handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "validation",
      detail: "Only the current approved fact-checked version can be published",
    });
    expect(dbMocks.createPublication).toHaveBeenCalledTimes(1);
  });

  it("returns a completed rollback retry even though that version is now live", async () => {
    const rolledBackItem = { ...item("published", 3), liveVersionId: VERSION_ID };
    dbMocks.getContentItem.mockResolvedValue(rolledBackItem);
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("published", "rollback"), itemRevision: 3 });
    dbMocks.getPublicationContext.mockResolvedValue({ ...releaseContext("published", "rollback", "published"), item: rolledBackItem });
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_rollback", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      operation: "rollback",
    });

    await expect(createContentRollbackHandler(options).handle(ctx)).resolves.toEqual({ completeness: 1 });
    expect(options.openPullRequest).not.toHaveBeenCalled();
    expect(options.resolveCredential).not.toHaveBeenCalled();
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("restores publication state when MDX preparation fails before an attempt starts", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing"));
    dbMocks.getContentDetail.mockRejectedValue(new Error("source store unavailable"));
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const { ctx } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    await expect(createContentPublishHandler(releaseOptions()).handle(ctx)).rejects.toMatchObject({ code: "provider_error" });
    expect(dbMocks.startPublicationAttempt).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, expectedItemRevision: 2, error: "source store unavailable" }),
    );
  });

  it("maps atomic creation validation failures without attempting publication recovery", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockRejectedValue(new ContentValidationError("Publication credential is not usable"));
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    await expect(createContentPublishHandler(options).handle(ctx)).rejects.toMatchObject({ code: "validation" });
    expect(dbMocks.getPublicationContext).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
    expect(options.resolveCredential).not.toHaveBeenCalled();
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("restores publication state when credential validation fails", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing"), itemRevision: 2 });
    dbMocks.getPublicationContext
      .mockResolvedValueOnce(releaseContext("publishing"))
      .mockRejectedValueOnce(new ContentValidationError("Publication credential is not usable"));
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    await expect(createContentPublishHandler(options).handle(ctx)).rejects.toMatchObject({ code: "validation" });
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, expectedItemRevision: 2, error: "Publication credential is not usable" }),
    );
    expect(dbMocks.startPublicationAttempt).not.toHaveBeenCalled();
    expect(options.resolveCredential).not.toHaveBeenCalled();
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("never persists or returns a credential token in provider errors", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("approved"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing"));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const options = releaseOptions({ openPullRequest: vi.fn(async () => { throw new Error("provider echoed secret-token"); }) });
    const { ctx } = jobContext("content_publish", { contentId: ITEM_ID, versionId: VERSION_ID, targetId: TARGET_ID });

    let failure: unknown;
    try {
      await createContentPublishHandler(options).handle(ctx);
    } catch (error) {
      failure = error;
    }
    expect((failure as { detail?: string }).detail).toContain("[redacted]");
    expect((failure as { detail?: string }).detail).not.toContain("secret-token");
    const persisted = dbMocks.markPublicationFailed.mock.calls[0]?.[1]?.error as string;
    expect(persisted).not.toContain("secret-token");
    expect(JSON.stringify(dbMocks.startPublicationAttempt.mock.calls)).not.toContain("secret-token");
  });

  it("opens a new deterministic rollback PR and enqueues live verification", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("published"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing", "rollback"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing", "rollback"));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPrOpen.mockResolvedValue(publication("pr_open", "rollback"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying", "rollback"));
    const options = releaseOptions();
    const { ctx, enqueueUnit } = jobContext("content_rollback", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      operation: "rollback",
    });

    await createContentRollbackHandler(options).handle(ctx);

    expect(options.openPullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ publicationId: PUBLICATION_ID, title: expect.stringContaining("rollback") }),
      expect.objectContaining({ baseBranch: "main" }),
    );
    expect(enqueueUnit).toHaveBeenCalledWith(expect.objectContaining({
      kind: "content_verify",
      idempotencyKey: `content:verify:${PUBLICATION_ID}`,
    }));
  });

  it("marks a failed rollback for restoration to published without enqueueing verification", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("published"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.createPublication.mockResolvedValue({ publication: publication("publishing", "rollback"), itemRevision: 2 });
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("publishing", "rollback"));
    dbMocks.getContentDetail.mockResolvedValue({ sources: [] });
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const options = releaseOptions({ openPullRequest: vi.fn(async () => { throw new Error("GitHub unavailable"); }) });
    const { ctx, enqueueUnit } = jobContext("content_rollback", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      operation: "rollback",
    });

    await expect(createContentRollbackHandler(options).handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "provider_error",
    });
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publicationId: PUBLICATION_ID,
        expectedItemRevision: 2,
        attemptId: ATTEMPT_ID,
        error: "GitHub unavailable",
      }),
    );
    expect(enqueueUnit).not.toHaveBeenCalled();
  });

  it("keeps an open PR pending without starting live transport", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    const transport = pageTransport(() => transportResponse(200, { "content-type": "text/html" }, html()));
    const options = releaseOptions({
      transport,
      readPullRequest: vi.fn(async () => mergedStatus({ state: "open", merged: false, baseCommitSha: null, baseReady: false })),
    });
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(options).handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "provider_error",
    });
    expect(options.readPullRequest).toHaveBeenCalledTimes(1);
    expect(options.readPullRequest).toHaveBeenCalledWith({
      prNumber: 42,
      branch: `seo/content-${PUBLICATION_ID}`,
      baseBranch: "main",
      files: [{ path: releaseArtifact().filePath, content: RELEASE_MDX }],
    }, expect.objectContaining({ token: "secret-token", repository: TARGET.repository, baseBranch: "main" }));
    expect(transport).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationVerifying).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
    expect(dbMocks.finishPublicationAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ attemptId: ATTEMPT_ID, publicationId: PUBLICATION_ID, status: "failed" }),
    );
  });

  it("keeps a merged PR pending until exact content reaches the current base branch", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    const transport = pageTransport(() => transportResponse(200, { "content-type": "text/html" }, html()));
    const options = releaseOptions({
      transport,
      readPullRequest: vi.fn(async () => mergedStatus({ baseReady: false })),
    });
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(options).handle(ctx)).rejects.toMatchObject({ code: "provider_error" });
    expect(options.readPullRequest).toHaveBeenCalledWith(expect.objectContaining({
      prNumber: 42,
      branch: `seo/content-${PUBLICATION_ID}`,
      baseBranch: "main",
      files: [{ path: releaseArtifact().filePath, content: RELEASE_MDX }],
    }), expect.any(Object));
    expect(transport).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationVerifying).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
  });

  it("marks a closed unmerged PR as a terminal publication failure", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const transport = pageTransport(() => transportResponse(200, { "content-type": "text/html" }, html()));
    const options = releaseOptions({
      transport,
      readPullRequest: vi.fn(async () => mergedStatus({ merged: false, baseCommitSha: null, baseReady: false })),
    });
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(options).handle(ctx)).rejects.toMatchObject({ code: "validation" });
    expect(transport).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, expectedItemRevision: 2, attemptId: ATTEMPT_ID }),
    );
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
  });

  it("rejects a force-pushed PR head before starting live transport", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("pr_open"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const transport = pageTransport(() => transportResponse(200, { "content-type": "text/html" }, html()));
    const options = releaseOptions({
      transport,
      readPullRequest: vi.fn(async () => mergedStatus({ headSha: "force-pushed-head-sha" })),
    });
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(options).handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "validation",
    });
    expect(transport).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationVerifying).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ attemptId: ATTEMPT_ID, error: "content_verify: pull request head changed" }),
    );
  });

  it.each(["verifying", "pr_open"] as const)("fails closed for a legacy %s publication without a durable release artifact", async (status) => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext(status, "publish", "publishing", null));
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const options = releaseOptions();
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(options).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
    expect(options.readPullRequest).not.toHaveBeenCalled();
    expect(dbMocks.startPublicationAttempt).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ publicationId: PUBLICATION_ID, error: "content_verify: durable release artifact is missing" }),
    );
    expect(dbMocks.markPublicationFailed.mock.calls[0]?.[1]).not.toHaveProperty("attemptId");
  });

  it.each([
    { label: "404", status: 404, error: "Live status 404" },
    { label: "500", status: 500, error: "Live status 500" },
    { label: "network", kind: "network" as const, error: `network for ${LIVE_URL}` },
    { label: "timeout", kind: "timeout" as const, error: `timeout for ${LIVE_URL}` },
  ])("retries a temporary live $label without making the publication terminal", async ({ status, kind, error }) => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("verifying"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    const transport = pageTransport((url) => {
      if (url.endsWith("/robots.txt")) return transportResponse(404, { "content-type": "text/plain" });
      if (kind) throw new CrawlFetchError(kind, url);
      return transportResponse(status!, { "content-type": "text/html" });
    });
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(releaseOptions({ transport })).handle(ctx)).rejects.toMatchObject({ code: "provider_error" });
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
    expect(dbMocks.finishPublicationAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ attemptId: ATTEMPT_ID, status: "failed", error: expect.stringContaining(error) }),
    );
  });

  it("marks verification failed when the live body mismatches and never marks published", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("verifying"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationFailed.mockResolvedValue(undefined);
    const changed = { ...ARTICLE, intro: "Stale live body." };
    const transport = pageTransport((url) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(200, { "content-type": "text/html" }, html(changed)));
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(releaseOptions({ transport })).handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "validation",
    });
    expect(dbMocks.markPublicationFailed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publicationId: PUBLICATION_ID,
        expectedItemRevision: 2,
        attemptId: ATTEMPT_ID,
        error: "Live rendered content does not match the exact content version",
      }),
    );
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
  });

  it("marks a matching live publication as published with optimistic revision CAS", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("publishing"));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("verifying"));
    dbMocks.markPublicationVerifying.mockResolvedValue(publication("verifying"));
    dbMocks.startPublicationAttempt.mockResolvedValue({ id: ATTEMPT_ID });
    dbMocks.markPublicationPublished.mockResolvedValue({ publication: publication("published"), item: item("published", 3) });
    const transport = pageTransport((url) => url.endsWith("/robots.txt")
      ? transportResponse(404, { "content-type": "text/plain" })
      : transportResponse(200, { "content-type": "text/html" }, html()));
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await createContentVerifyHandler(releaseOptions({ transport })).handle(ctx);

    expect(dbMocks.markPublicationPublished).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publicationId: PUBLICATION_ID,
        expectedItemRevision: 2,
        liveUrl: LIVE_URL,
        attemptId: ATTEMPT_ID,
        response: expect.objectContaining({
          renderedContentDigest: expect.any(String),
          expectedContentDigest: expect.any(String),
        }),
      }),
    );
    const response = dbMocks.markPublicationPublished.mock.calls[0]?.[1]?.response as Record<string, unknown>;
    expect(response.renderedContentDigest).toBe(response.expectedContentDigest);
    expect(dbMocks.markPublicationFailed).not.toHaveBeenCalled();
  });

  it("returns immediately for an already published verification", async () => {
    dbMocks.getContentItem.mockResolvedValue(item("published", 3));
    dbMocks.getContentVersion.mockResolvedValue(VERSION);
    dbMocks.getPublicationContext.mockResolvedValue(releaseContext("published", "publish", "published"));
    const { ctx } = jobContext("content_verify", {
      contentId: ITEM_ID,
      versionId: VERSION_ID,
      targetId: TARGET_ID,
      publicationId: PUBLICATION_ID,
    });

    await expect(createContentVerifyHandler(releaseOptions()).handle(ctx)).resolves.toEqual({ completeness: 1 });
    expect(dbMocks.markPublicationPublished).not.toHaveBeenCalled();
  });
});
