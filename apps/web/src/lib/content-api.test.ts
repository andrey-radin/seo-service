import { createHash } from "node:crypto";
import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared/contracts/content";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DatabaseModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; workspaceId: string; role: "user" | "admin" },
  assertProjectAccess: vi.fn(),
  listContentItems: vi.fn(),
  listContentVersionContents: vi.fn(),
  getContentItem: vi.fn(),
  getContentVersion: vi.fn(),
  getContentDetail: vi.fn(),
  listPublications: vi.fn(),
  reviewContentVersion: vi.fn(),
  getUsableTarget: vi.fn(),
  listTargets: vi.fn(),
  listCredentials: vi.fn(),
  createTarget: vi.fn(),
  updateTarget: vi.fn(),
  deleteTarget: vi.fn(),
  dbSelect: vi.fn(),
  dbLimit: vi.fn(),
  enqueueRun: vi.fn(),
}));

vi.mock("./session", () => ({ getCurrentUser: vi.fn(async () => mocks.user) }));
vi.mock("./db", () => ({
  getDb: () => ({ select: mocks.dbSelect }),
  withWorkspace: async (_workspaceId: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("./content-publication-targets", () => ({
  getUsableContentPublicationTarget: mocks.getUsableTarget,
  listContentPublicationTargets: mocks.listTargets,
  listContentCredentialChoices: mocks.listCredentials,
  createContentPublicationTarget: mocks.createTarget,
  updateContentPublicationTarget: mocks.updateTarget,
  deleteContentPublicationTarget: mocks.deleteTarget,
}));
vi.mock("../app/api/runs/route", () => ({ POST: mocks.enqueueRun }));
vi.mock("@seo/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DatabaseModule>();
  return {
    ...actual,
    assertProjectAccess: mocks.assertProjectAccess,
    listContentItems: mocks.listContentItems,
    listContentVersionContents: mocks.listContentVersionContents,
    getContentItem: mocks.getContentItem,
    getContentVersion: mocks.getContentVersion,
    getContentDetail: mocks.getContentDetail,
    listPublications: mocks.listPublications,
    reviewContentVersion: mocks.reviewContentVersion,
  };
});

import { GET as listContent, POST as produceContent } from "../app/api/projects/[projectId]/content/route";
import { GET as getContent } from "../app/api/projects/[projectId]/content/[contentId]/route";
import { POST as review } from "../app/api/projects/[projectId]/content/[contentId]/review/route";
import { POST as release } from "../app/api/projects/[projectId]/content/[contentId]/release/route";
import { GET as listTargets, POST as createTarget } from "../app/api/projects/[projectId]/content/publication-targets/route";
import { PATCH as updateTarget, DELETE as deleteTarget } from "../app/api/projects/[projectId]/content/publication-targets/[targetId]/route";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const OLD_VERSION = "55555555-5555-4555-8555-555555555555";
const TARGET = "66666666-6666-4666-8666-666666666666";
const CREDENTIAL = "99999999-9999-4999-8999-999999999999";
const ARTICLE_HASH = createHash("sha256").update('{"slug":"statya"}').digest("hex");
const NOW = new Date("2026-11-26T10:00:00.000Z");
const NON_PASS_STATUSES = ["warn", "skip", "fail", "error"] as const;
const context = (contentId: string) => ({
  params: Promise.resolve({ projectId: PROJECT, contentId }),
});
const listContext = () => ({ params: Promise.resolve({ projectId: PROJECT }) });
const targetContext = (targetId = TARGET) => ({ params: Promise.resolve({ projectId: PROJECT, targetId }) });
const jsonRequest = (body: unknown, headers: Record<string, string> = {}) => new Request("https://seo.test/api", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

function itemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ITEM,
    workspaceId: "88888888-8888-4888-8888-888888888888",
    projectId: PROJECT,
    slug: "statya",
    primaryUrl: null,
    language: "ru",
    ownerId: "77777777-7777-4777-8777-777777777777",
    status: "review",
    revision: 1,
    draftVersionId: VERSION,
    liveVersionId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function versionRow(id = VERSION, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: "88888888-8888-4888-8888-888888888888",
    itemId: ITEM,
    versionNo: 1,
    stage: "fact_checked",
    content: { slug: "statya" },
    metadata: {},
    contentHash: ARTICLE_HASH,
    schemaVersion: "content-article.v1",
    runId: null,
    createdAt: NOW,
    ...overrides,
  };
}

function targetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TARGET,
    workspaceId: "88888888-8888-4888-8888-888888888888",
    projectId: PROJECT,
    name: "Сайт",
    adapter: "github_pr",
    repository: "org/site",
    baseBranch: "main",
    contentPath: "content/articles",
    liveUrl: "https://example.ru",
    credentialId: CREDENTIAL,
    enabled: true,
    ciphertext: "must-not-leak",
    ...overrides,
  };
}

const validTargetBody = {
  name: "Сайт",
  adapter: "github_pr",
  repository: "org/site",
  baseBranch: "main",
  contentPath: "content/articles",
  liveUrl: "https://example.ru",
  credentialId: CREDENTIAL,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "77777777-7777-4777-8777-777777777777", workspaceId: "88888888-8888-4888-8888-888888888888", role: "user" };
  mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT, domain: "example.ru" });
  mocks.listContentItems.mockResolvedValue([]);
  mocks.listContentVersionContents.mockResolvedValue([]);
  mocks.getContentItem.mockResolvedValue(itemRow());
  mocks.getContentVersion.mockImplementation(async (_db: unknown, _itemId: string, versionId: string) => versionRow(versionId));
  mocks.getContentDetail.mockResolvedValue({
    item: itemRow(),
    versions: [versionRow()],
    reviews: [],
    sources: [],
    gates: REQUIRED_BLOCKING_GATE_IDS.map((gateId) => ({
      id: `gate-${gateId}`,
      versionId: VERSION,
      itemId: ITEM,
      gateId,
      blocking: true,
      status: "pass",
      details: {},
      evidenceRefs: [],
    })),
  });
  mocks.listPublications.mockResolvedValue([]);
  mocks.reviewContentVersion.mockResolvedValue({
    item: itemRow({ status: "approved" }),
    review: { id: "review", versionId: VERSION, reviewerId: mocks.user.id, decision: "approve", comment: null, createdAt: NOW },
  });
  mocks.getUsableTarget.mockResolvedValue(targetRow());
  mocks.listTargets.mockResolvedValue([]);
  mocks.listCredentials.mockResolvedValue([]);
  mocks.createTarget.mockResolvedValue(targetRow());
  mocks.updateTarget.mockResolvedValue(targetRow());
  mocks.deleteTarget.mockResolvedValue(targetRow({ enabled: false }));
  mocks.dbLimit.mockResolvedValue([{ id: "record" }]);
  mocks.dbSelect.mockReturnValue({
    from: vi.fn(() => ({ where: vi.fn(() => ({ limit: mocks.dbLimit })) })),
  });
  mocks.enqueueRun.mockResolvedValue(Response.json({ runId: "run" }, { status: 201 }));
});

describe("content API authentication and tenant boundaries", () => {
  it("requires a session", async () => {
    mocks.user = null;
    expect((await listContent(new Request("https://seo.test"), listContext())).status).toBe(401);
    expect(mocks.assertProjectAccess).not.toHaveBeenCalled();
  });

  it("returns 404 for a foreign project without listing content", async () => {
    const { NotFoundError } = await import("@seo/db");
    mocks.assertProjectAccess.mockRejectedValue(new NotFoundError());
    expect((await listContent(new Request("https://seo.test"), listContext())).status).toBe(404);
    expect(mocks.listContentItems).not.toHaveBeenCalled();
  });

  it("returns 404 for a malformed content UUID before querying", async () => {
    expect((await getContent(new Request("https://seo.test"), context("not-a-uuid"))).status).toBe(404);
    expect(mocks.getContentItem).not.toHaveBeenCalled();
  });

  it("returns 404 for content in another project", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ projectId: OTHER_PROJECT }));
    expect((await getContent(new Request("https://seo.test"), context(ITEM))).status).toBe(404);
    expect(mocks.getContentDetail).not.toHaveBeenCalled();
  });

  it("rejects client workspace identity and actor spoofing", async () => {
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", workspaceId: OTHER_PROJECT,
    }), listContext());
    expect(response.status).toBe(400);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("forwards only a frozen content_produce plan with the session project", async () => {
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya",
      authorName: "Анна Эксперт", authorRole: "SEO-редактор", authorProfileUrl: "https://example.test/anna", lastmod: "2026-11-29",
    }), listContext());
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const runCall = mocks.enqueueRun.mock.calls[0];
    expect(runCall).toBeDefined();
    const forwarded = JSON.parse(await runCall![0].text()) as Record<string, unknown>;
    expect(forwarded).toMatchObject({ kind: "pipeline", id: "content_produce", projectId: PROJECT });
    expect(forwarded).not.toHaveProperty("workspaceId");
    expect(forwarded).not.toHaveProperty("actor");
    expect(forwarded).not.toHaveProperty("action");
    expect(forwarded.input).toMatchObject({
      projectId: PROJECT, slug: "statya", authorName: "Анна Эксперт", authorRole: "SEO-редактор", authorProfileUrl: "https://example.test/anna", lastmod: "2026-11-29",
    });
  });

  it("forwards the session cookie to the existing run handler", async () => {
    await produceContent(jsonRequest({ brand: "Бренд", topic: "Тема статьи", slug: "statya" }, { cookie: "session=test" }), listContext());
    expect(mocks.enqueueRun.mock.calls[0]![0].headers.get("cookie")).toBe("session=test");
  });

  it("enqueues plan as the content_plan tool", async () => {
    const response = await produceContent(jsonRequest({ action: "plan", brand: "Бренд", topic: "Тема статьи", slug: "statya" }), listContext());
    expect(response.status).toBe(201);
    const forwarded = JSON.parse(await mocks.enqueueRun.mock.calls[0]![0].text()) as Record<string, unknown>;
    expect(forwarded).toMatchObject({ kind: "tool", id: "content_plan", projectId: PROJECT });
    expect(forwarded.input).not.toHaveProperty("action");
  });

  it("enqueues refresh with exact lineage as the content_refresh tool", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "published", liveVersionId: VERSION }));
    const response = await produceContent(jsonRequest({
      action: "refresh",
      contentId: ITEM,
      refreshFromVersionId: VERSION,
      refreshReason: "Устаревшие факты",
      brand: "Бренд",
      topic: "Тема статьи",
      slug: "statya",
    }), listContext());
    expect(response.status).toBe(201);
    const forwarded = JSON.parse(await mocks.enqueueRun.mock.calls[0]![0].text()) as { kind: string; id: string; input: Record<string, unknown> };
    expect(forwarded).toMatchObject({ kind: "tool", id: "content_refresh" });
    expect(forwarded.input).toMatchObject({ contentId: ITEM, refreshFromVersionId: VERSION, refreshReason: "Устаревшие факты" });
  });

  it("rejects refresh while another publication is active", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "publishing" }));
    const response = await produceContent(jsonRequest({
      action: "refresh", contentId: ITEM, refreshFromVersionId: VERSION, refreshReason: "Причина",
      brand: "Бренд", topic: "Тема статьи", slug: "statya",
    }), listContext());
    expect(response.status).toBe(409);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("forbids a non-admin from assigning another owner", async () => {
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", ownerId: OTHER_PROJECT,
    }), listContext());
    expect(response.status).toBe(403);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("returns 404 when an administrator assigns an owner outside the workspace", async () => {
    mocks.user = { ...mocks.user!, role: "admin" };
    mocks.dbLimit.mockResolvedValue([]);
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", ownerId: OTHER_PROJECT,
    }), listContext());
    expect(response.status).toBe(404);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("rejects a primary URL outside the project domain before queueing", async () => {
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", primaryUrl: "https://foreign.example/article",
    }), listContext());
    expect(response.status).toBe(400);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("returns 404 for a keyword set from another project", async () => {
    mocks.dbLimit.mockResolvedValue([]);
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", keywordSetId: OTHER_PROJECT,
    }), listContext());
    expect(response.status).toBe(404);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("returns 404 for a cluster from another project", async () => {
    mocks.dbLimit.mockResolvedValue([]);
    const response = await produceContent(jsonRequest({
      brand: "Бренд", topic: "Тема статьи", slug: "statya", clusterId: OTHER_PROJECT,
    }), listContext());
    expect(response.status).toBe(404);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("returns minimized list DTOs without tenant ownership fields", async () => {
    mocks.listContentItems.mockResolvedValue([itemRow()]);
    const response = await listContent(new Request("https://seo.test"), listContext());
    const data = await response.json() as { items: Array<Record<string, unknown>> };
    expect(data.items[0]).toMatchObject({ id: ITEM, slug: "statya", updatedAt: NOW.toISOString() });
    expect(data.items[0]).not.toHaveProperty("workspaceId");
    expect(data.items[0]).not.toHaveProperty("ownerId");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("content detail DTO", () => {
  it("includes targets and credentials after reload without exposing secret columns", async () => {
    mocks.getContentDetail.mockResolvedValue({
      item: itemRow(),
      versions: [versionRow()],
      reviews: [],
      sources: [],
      gates: [],
    });
    mocks.listPublications.mockResolvedValue([{
      id: "publication", itemId: ITEM, targetId: TARGET, versionId: VERSION, operation: "publish", status: "published",
      prUrl: "https://github.com/org/site/pull/1", liveVerifiedAt: NOW, error: "HTTP 401: ghp_abcdefghijklmnop", createdAt: NOW,
      workspaceId: "private", idempotencyKey: "private", requestedBy: "private",
    }]);
    mocks.listTargets.mockResolvedValue([targetRow()]);
    mocks.listCredentials.mockResolvedValue([{
      id: CREDENTIAL, provider: "github", scope: "project", kind: "static", status: "valid", projectId: PROJECT,
      ciphertext: "must-not-leak", iv: "must-not-leak", tag: "must-not-leak",
    }]);
    const response = await getContent(new Request("https://seo.test"), context(ITEM));
    const data = await response.json() as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(data.targets).toEqual([expect.objectContaining({ id: TARGET, credentialId: CREDENTIAL })]);
    expect(data.credentials).toEqual([expect.objectContaining({ id: CREDENTIAL, kind: "static", status: "valid" })]);
    expect(data.publications).toEqual([expect.objectContaining({ targetId: TARGET, liveVerifiedAt: NOW.toISOString() })]);
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain("must-not-leak");
    expect(serialized).not.toContain("ghp_abcdefghijklmnop");
    expect(serialized).toContain("[redacted]");
    expect(serialized).not.toContain("idempotencyKey");
    expect(serialized).not.toContain("workspaceId");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("exact-version review", () => {
  it("does not call the repository for a stale version", async () => {
    const response = await review(jsonRequest({ versionId: OLD_VERSION, decision: "approve" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.reviewContentVersion).not.toHaveBeenCalled();
  });

  it("passes the exact fact_checked version without caller-controlled gate policy", async () => {
    const response = await review(jsonRequest({ versionId: VERSION, decision: "approve", comment: "Проверено" }), context(ITEM));
    expect(response.status).toBe(201);
    expect(mocks.reviewContentVersion).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ workspaceId: mocks.user!.workspaceId }), {
      itemId: ITEM,
      versionId: VERSION,
      decision: "approve",
      comment: "Проверено",
    });
    expect(mocks.reviewContentVersion.mock.calls[0]![2]).not.toHaveProperty("workspaceId");
    expect(mocks.reviewContentVersion.mock.calls[0]![2]).not.toHaveProperty("requiredGateIds");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(REQUIRED_BLOCKING_GATE_IDS)("rejects approval when required %s is missing", async (missingGateId) => {
    mocks.getContentDetail.mockResolvedValue({
      item: itemRow(), versions: [], reviews: [], sources: [],
      gates: REQUIRED_BLOCKING_GATE_IDS.filter((gateId) => gateId !== missingGateId)
        .map((gateId) => ({ id: gateId, gateId, blocking: false, status: "pass" })),
    });
    const response = await review(jsonRequest({ versionId: VERSION, decision: "approve" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.reviewContentVersion).not.toHaveBeenCalled();
  });

  it.each(REQUIRED_BLOCKING_GATE_IDS.flatMap((gateId) =>
    NON_PASS_STATUSES.map((status) => ({ gateId, status })),
  ))("rejects approval when required $gateId is $status and persisted as non-blocking", async ({ gateId, status }) => {
    mocks.getContentDetail.mockResolvedValue({
      item: itemRow(), versions: [], reviews: [], sources: [],
      gates: REQUIRED_BLOCKING_GATE_IDS.map((requiredGateId) => ({
        id: requiredGateId,
        gateId: requiredGateId,
        blocking: false,
        status: requiredGateId === gateId ? status : "pass",
      })),
    });
    const response = await review(jsonRequest({ versionId: VERSION, decision: "approve" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.reviewContentVersion).not.toHaveBeenCalled();
  });

  it.each(NON_PASS_STATUSES)("rejects a non-required blocking gate with %s after required gates pass", async (status) => {
    mocks.getContentDetail.mockResolvedValue({
      item: itemRow(), versions: [], reviews: [], sources: [],
      gates: [
        ...REQUIRED_BLOCKING_GATE_IDS.map((gateId) => ({ id: gateId, gateId, blocking: false, status: "pass" })),
        { id: "readability", gateId: "readability", blocking: true, status },
      ],
    });
    const response = await review(jsonRequest({ versionId: VERSION, decision: "approve" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.reviewContentVersion).not.toHaveBeenCalled();
  });

  it("accepts required gates that pass when persisted as non-blocking", async () => {
    mocks.getContentDetail.mockResolvedValue({
      item: itemRow(), versions: [], reviews: [], sources: [],
      gates: REQUIRED_BLOCKING_GATE_IDS.map((gateId) => ({ id: gateId, gateId, blocking: false, status: "pass" })),
    });
    const response = await review(jsonRequest({ versionId: VERSION, decision: "approve" }), context(ITEM));
    expect(response.status).toBe(201);
    expect(mocks.reviewContentVersion).toHaveBeenCalledTimes(1);
  });

  it("requires a comment for rejection", async () => {
    const response = await review(jsonRequest({ versionId: VERSION, decision: "reject" }), context(ITEM));
    expect(response.status).toBe(400);
    expect(mocks.reviewContentVersion).not.toHaveBeenCalled();
  });
});

describe("release validation", () => {
  it("enqueues frozen content_release for the exact approved version", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "approved", liveVersionId: OLD_VERSION }));
    const response = await release(jsonRequest({ versionId: VERSION, targetId: TARGET, operation: "publish" }), context(ITEM));
    expect(response.status).toBe(201);
    const runCall = mocks.enqueueRun.mock.calls[0];
    expect(runCall).toBeDefined();
    const forwarded = JSON.parse(await runCall![0].text()) as { id: string; input: Record<string, unknown> };
    expect(forwarded).toMatchObject({ kind: "pipeline", id: "content_release", projectId: PROJECT });
    expect(forwarded.input).toEqual({ contentId: ITEM, versionId: VERSION, targetId: TARGET, operation: "publish" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects publication without an exact-version approval record", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "approved" }));
    mocks.dbLimit.mockResolvedValue([]);
    const response = await release(jsonRequest({ versionId: VERSION, targetId: TARGET }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("rejects publication of a non-current version", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "approved" }));
    const response = await release(jsonRequest({ versionId: OLD_VERSION, targetId: TARGET }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("rejects a version with a schema or hash mismatch", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "approved" }));
    mocks.getContentVersion.mockResolvedValue(versionRow(VERSION, { contentHash: "0".repeat(64) }));
    const response = await release(jsonRequest({ versionId: VERSION, targetId: TARGET }), context(ITEM));
    expect(response.status).toBe(400);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("enables rollback only for a different version verified on the same target", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "published", liveVersionId: VERSION }));
    const response = await release(jsonRequest({ versionId: OLD_VERSION, targetId: TARGET, operation: "rollback" }), context(ITEM));
    expect(response.status).toBe(201);
    const forwarded = JSON.parse(await mocks.enqueueRun.mock.calls[0]![0].text()) as { input: Record<string, unknown> };
    expect(forwarded.input).toEqual({ contentId: ITEM, versionId: OLD_VERSION, targetId: TARGET, operation: "rollback" });
  });

  it("rejects rollback without prior live verification", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "published", liveVersionId: VERSION }));
    mocks.dbLimit.mockResolvedValue([]);
    const response = await release(jsonRequest({ versionId: OLD_VERSION, targetId: TARGET, operation: "rollback" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("rejects rollback to the live version", async () => {
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "published", liveVersionId: VERSION }));
    const response = await release(jsonRequest({ versionId: VERSION, targetId: TARGET, operation: "rollback" }), context(ITEM));
    expect(response.status).toBe(409);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });

  it("maps a foreign publication target to 404", async () => {
    const { NotFoundError } = await import("@seo/db");
    mocks.getContentItem.mockResolvedValue(itemRow({ status: "approved" }));
    mocks.getUsableTarget.mockRejectedValue(new NotFoundError());
    const response = await release(jsonRequest({ versionId: VERSION, targetId: TARGET }), context(ITEM));
    expect(response.status).toBe(404);
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
  });
});

describe("publication target CRUD routes", () => {
  it("lists only safe target and credential DTOs", async () => {
    mocks.listTargets.mockResolvedValue([targetRow()]);
    mocks.listCredentials.mockResolvedValue([{ id: CREDENTIAL, provider: "github", scope: "project", kind: "static", status: "valid", projectId: PROJECT, ciphertext: "secret" }]);
    const response = await listTargets(new Request("https://seo.test"), listContext());
    const data = await response.json() as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(JSON.stringify(data)).not.toContain("secret");
    expect(JSON.stringify(data)).not.toContain("workspaceId");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("creates a target and strips internal columns", async () => {
    const response = await createTarget(jsonRequest(validTargetBody), listContext());
    const data = await response.json() as { target: Record<string, unknown> };
    expect(response.status).toBe(201);
    expect(mocks.createTarget).toHaveBeenCalledWith(expect.anything(), expect.anything(), PROJECT, expect.objectContaining(validTargetBody));
    expect(data.target).not.toHaveProperty("workspaceId");
    expect(data.target).not.toHaveProperty("ciphertext");
  });

  it("rejects unsafe content paths before target creation", async () => {
    const response = await createTarget(jsonRequest({ ...validTargetBody, contentPath: "../articles" }), listContext());
    expect(response.status).toBe(400);
    expect(mocks.createTarget).not.toHaveBeenCalled();
  });

  it("updates a target", async () => {
    const response = await updateTarget(jsonRequest({ name: "Новое имя" }), targetContext());
    expect(response.status).toBe(200);
    expect(mocks.updateTarget).toHaveBeenCalledWith(expect.anything(), expect.anything(), PROJECT, TARGET, { name: "Новое имя" });
  });

  it("deletes a target logically and preserves its audit DTO", async () => {
    const response = await deleteTarget(new Request("https://seo.test", { method: "DELETE" }), targetContext());
    const data = await response.json() as { target: { enabled: boolean } };
    expect(response.status).toBe(200);
    expect(data.target.enabled).toBe(false);
    expect(mocks.deleteTarget).toHaveBeenCalledWith(expect.anything(), expect.anything(), PROJECT, TARGET);
  });

  it("returns 404 for a foreign target on delete", async () => {
    const { NotFoundError } = await import("@seo/db");
    mocks.deleteTarget.mockRejectedValue(new NotFoundError());
    const response = await deleteTarget(new Request("https://seo.test", { method: "DELETE" }), targetContext());
    expect(response.status).toBe(404);
  });
});
