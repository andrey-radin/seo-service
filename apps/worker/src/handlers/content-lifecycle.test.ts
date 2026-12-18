import { randomUUID } from "node:crypto";
import type { FetchResult, fetchPage } from "@seo/crawler";
import { contentProduceInputSchema } from "@seo/content";
import type { Database } from "@seo/db";
import { LlmError, type LlmProvider } from "@seo/llm";
import { errorClassDefinition } from "@seo/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config";
import { silentLogger } from "../logger";
import type { WorkerQueue } from "../ports";
import { Worker } from "../worker";
import {
  createContentDraftHandler,
  createContentFactCheckHandler,
  createContentGateHandler,
  createContentPlanHandler,
  relevantCannibalizationConflicts,
  resolveContentSemanticPlan,
  type ContentLifecycleHandlerOptions,
} from "./content-lifecycle";
import type { ContentRunContext } from "./content-store";
import { createMemoryStore, createTestContext } from "./test-support";
import { HandlerRegistry } from "./types";

import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  appendContentVersion: vi.fn(),
  createContentItem: vi.fn(),
  getContentDetail: vi.fn(),
  getContentItem: vi.fn(),
  getContentPreflightConflicts: vi.fn(),
  getContentVersion: vi.fn(),
  listContentAssets: vi.fn(),
  listContentItems: vi.fn(),
  listPublishedDuplicateCandidates: vi.fn(),
  markContentSourceFailed: vi.fn(),
  markContentSourceVerified: vi.fn(),
  recordContentRefresh: vi.fn(),
  replaceContentFacts: vi.fn(),
  replaceKeywordClaims: vi.fn(),
  saveContentGateResults: vi.fn(),
  transitionContentItem: vi.fn(),
  upsertContentSources: vi.fn(),
}));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  ...mocks,
}));

vi.mock("../evidence/page", () => ({
  createPageEvidenceSinkFromDir: () => ({ record: async () => ({ sha256: "a".repeat(64) }) }),
}));

describe("pre-publication cannibalization scope", () => {
  it("keeps only conflicts tied to the article URL or semantic phrases", () => {
    const base = {
      keywordId: "kw", phrase: "SEO", dates: [], engine: "yandex", region: "213", device: "desktop",
    };
    const conflicts = [
      { ...base, kind: "multi_target" as const, severity: "critical" as const, urls: ["/new", "/old"], detail: "two targets" },
      { ...base, keywordId: "other", phrase: "другая тема", kind: "multi_url" as const, severity: "warning" as const, urls: ["/other"], detail: "other" },
    ];
    expect(relevantCannibalizationConflicts(conflicts, {
      primaryUrl: "https://example.test/new",
      slug: "new",
      phrases: ["seo"],
    })).toEqual([conflicts[0]]);
  });
});

const PROJECT = randomUUID();
const RUN = randomUUID();
const ITEM = randomUUID();
const VERSION = randomUUID();
const PLAN_VERSION = randomUUID();
const SOURCE = "source-1";
const sourceUrl = "https://source.test/report";
const excerpt = "В отчёте указан рост 12%.";
const actor = { userId: randomUUID(), workspaceId: randomUUID(), role: "user" as const };
const plan = {
  projectId: PROJECT,
  contentId: ITEM,
  brand: "Пример",
  topic: "Рост продаж в 2026 году",
  slug: "rost-prodazh",
  region: "213",
  semanticCore: ["рост продаж"],
  sources: [{ id: SOURCE, url: sourceUrl, title: "Отчёт", excerpt }],
  method: "cloud" as const,
};
const article = {
  title: "Рост продаж",
  slug: plan.slug,
  metaTitle: "Рост продаж: разбор",
  metaDescription: "Проверяемые данные о росте продаж и рекомендации для бизнеса.",
  intro: "Рост продаж зависит от спроса и качества обслуживания.",
  sections: [
    { heading: "Данные", level: 2, paragraphs: ["В отчёте указан рост 12%."], bullets: [] },
    { heading: "Факторы", level: 2, paragraphs: ["Спрос влияет на выручку компании."], bullets: [] },
    { heading: "Выводы", level: 2, paragraphs: ["Планирование помогает снизить риски."], bullets: [] },
  ],
  faq: [{ question: "Что важно?", answer: "Проверять источники и планировать запасы." }],
  keyPhrases: ["рост продаж"],
  cta: "Обсудите проект",
  notes: [],
  citations: [{ claim: "В отчёте указан рост 12%.", sourceIds: [SOURCE] }],
};
const item = {
  id: ITEM,
  workspaceId: actor.workspaceId,
  projectId: PROJECT,
  kind: "article",
  language: "ru",
  slug: plan.slug,
  primaryUrl: null,
  ownerId: actor.userId,
  status: "planned",
  revision: 0,
  draftVersionId: null,
  liveVersionId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const draftVersion = {
  id: VERSION,
  itemId: ITEM,
  projectId: PROJECT,
  versionNo: 3,
  stage: "draft",
  content: article,
  metadata: { planVersionId: PLAN_VERSION },
  contentHash: "b".repeat(64),
  schemaVersion: "content-article.v1",
  promptVersion: "content-lifecycle.v1",
  model: "test-model",
  parentVersionId: PLAN_VERSION,
  runId: RUN,
  createdBy: actor.userId,
  createdAt: new Date(),
};

function options(overrides: Partial<ContentLifecycleHandlerOptions> = {}): ContentLifecycleHandlerOptions {
  const context: ContentRunContext = {
    db: {} as Database,
    actor,
    projectId: PROJECT,
    manifest: {},
  };
  return {
    contentStore: { withRun: async (_runId, operation) => operation(context) },
    ...overrides,
  };
}

function page(body: string): FetchResult {
  return {
    url: sourceUrl,
    finalUrl: sourceUrl,
    status: 200,
    ok: true,
    depth: 0,
    headers: {},
    contentType: "text/html",
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    ttfbMs: 1,
    redirects: [],
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timeout");
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createContentItem.mockResolvedValue(item);
  mocks.getContentItem.mockResolvedValue(item);
  mocks.getContentPreflightConflicts.mockResolvedValue({
    ownershipConflicts: [], urlConflicts: [], clusterConflicts: [],
  });
  mocks.getContentDetail.mockResolvedValue({ item, versions: [], reviews: [], sources: [], gates: [] });
  mocks.getContentVersion.mockResolvedValue(draftVersion);
  mocks.listContentAssets.mockResolvedValue([]);
  mocks.listContentItems.mockResolvedValue([]);
  mocks.listPublishedDuplicateCandidates.mockResolvedValue([]);
  mocks.appendContentVersion.mockResolvedValue({ version: { ...draftVersion, id: randomUUID() }, item });
  mocks.transitionContentItem.mockResolvedValue(undefined);
  mocks.upsertContentSources.mockResolvedValue([]);
  mocks.markContentSourceVerified.mockResolvedValue(undefined);
  mocks.markContentSourceFailed.mockResolvedValue(undefined);
  mocks.replaceContentFacts.mockResolvedValue(undefined);
  mocks.replaceKeywordClaims.mockResolvedValue(undefined);
  mocks.saveContentGateResults.mockResolvedValue(undefined);
});

describe("content lifecycle handlers", () => {
  it("blocks ownership conflict before SERP/LLM and does not save a plan", async () => {
    mocks.getContentPreflightConflicts.mockResolvedValue({
      ownershipConflicts: ["чужой домен"], urlConflicts: [], clusterConflicts: [],
    });
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "content_plan", payload: plan });
    await expect(createContentPlanHandler(store, options()).handle(ctx))
      .rejects.toMatchObject({ code: "validation" });
    expect(mocks.transitionContentItem).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      expectedStatus: "planned", targetStatus: "blocked",
    }));
    expect(mocks.upsertContentSources).not.toHaveBeenCalled();
    expect(mocks.appendContentVersion).not.toHaveBeenCalled();
  });

  it("rejects a payload for another project before creating content", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "content_plan", payload: { ...plan, projectId: randomUUID() } });
    await expect(createContentPlanHandler(store, options()).handle(ctx))
      .rejects.toMatchObject({ code: "validation" });
    expect(mocks.createContentItem).not.toHaveBeenCalled();
  });

  it("verifies excerpt against fetched page before marking evidence supported", async () => {
    let verificationStatus = "unverified";
    const sourceRow = {
      id: randomUUID(), itemId: ITEM, externalRef: SOURCE, url: sourceUrl, title: "Отчёт", excerpt,
      publishedAt: null, checkedAt: null, verifiedAt: null, license: null, evidenceSha256: null,
      failureReason: null, verificationStatus,
    };
    mocks.getContentItem.mockResolvedValue({ ...item, status: "fact_check", revision: 2, draftVersionId: VERSION });
    mocks.getContentDetail.mockImplementation(async () => ({
      item, versions: [], reviews: [], gates: [], sources: [{ ...sourceRow, verificationStatus }],
    }));
    mocks.getContentVersion.mockImplementation(async (_db, _itemId, versionId) =>
      versionId === PLAN_VERSION ? { ...draftVersion, id: PLAN_VERSION, stage: "plan", content: plan, metadata: {} } : draftVersion);
    mocks.markContentSourceVerified.mockImplementation(async () => { verificationStatus = "verified"; });
    const loader = (async () => page(`<html><body><p>${excerpt}</p></body></html>`)) as typeof fetchPage;
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "content_fact_check", payload: plan });
    await createContentFactCheckHandler(store, options({ fetchPageImpl: loader })).handle(ctx);
    expect(mocks.markContentSourceFailed.mock.calls).toEqual([]);
    expect(mocks.markContentSourceVerified).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      evidenceSha256: "a".repeat(64),
    }));
    expect(mocks.replaceContentFacts).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      facts: [expect.objectContaining({ claim: "В отчёте указан рост 12%.", status: "supported" })],
    }));
    expect(mocks.markContentSourceFailed).not.toHaveBeenCalled();
  });

  it("does not verify a source when its excerpt is absent from the page", async () => {
    const sourceRow = {
      id: randomUUID(), itemId: ITEM, externalRef: SOURCE, url: sourceUrl, title: "Отчёт", excerpt,
      publishedAt: null, checkedAt: null, verifiedAt: null, license: null, evidenceSha256: null,
      failureReason: null, verificationStatus: "unverified",
    };
    mocks.getContentItem.mockResolvedValue({ ...item, status: "fact_check", revision: 2, draftVersionId: VERSION });
    mocks.getContentDetail.mockResolvedValue({ item, versions: [], reviews: [], sources: [sourceRow], gates: [] });
    mocks.getContentVersion.mockImplementation(async (_db, _itemId, versionId) =>
      versionId === PLAN_VERSION ? { ...draftVersion, id: PLAN_VERSION, stage: "plan", content: plan, metadata: {} } : draftVersion);
    const loader = (async () => page("<html><body><p>Другой текст без подтверждения.</p></body></html>")) as typeof fetchPage;
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "content_fact_check", payload: plan });
    await createContentFactCheckHandler(store, options({ fetchPageImpl: loader })).handle(ctx);
    expect(mocks.markContentSourceVerified).not.toHaveBeenCalled();
    expect(mocks.markContentSourceFailed).toHaveBeenCalled();
    expect(mocks.replaceContentFacts).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      facts: [expect.objectContaining({ status: "unverified" })],
    }));
  });

  it("blocks a fact-checked article that duplicates a published version", async () => {
    const checked = { ...draftVersion, stage: "fact_checked" };
    mocks.getContentItem.mockResolvedValue({ ...item, status: "review", revision: 4, draftVersionId: VERSION });
    mocks.getContentVersion.mockImplementation(async (_db, _itemId, versionId) => {
      if (versionId === PLAN_VERSION) return { ...draftVersion, id: PLAN_VERSION, stage: "plan", content: plan, metadata: {} };
      if (versionId === "candidate-version") return { ...checked, id: "candidate-version", itemId: "candidate-item" };
      return checked;
    });
    mocks.listPublishedDuplicateCandidates.mockResolvedValue([{ id: "candidate-item", url: "/other", versionId: "candidate-version" }]);
    const { store, state } = createMemoryStore();
    state.projectDomains.set(PROJECT, "example.ru");
    const { ctx } = createTestContext({ kind: "content_gate", payload: plan });
    await createContentGateHandler(store, options()).handle(ctx);
    expect(mocks.saveContentGateResults).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      results: expect.arrayContaining([expect.objectContaining({ gateId: "duplicates", status: "fail", blocking: true })]),
    }));
    expect(mocks.transitionContentItem).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      expectedStatus: "review", targetStatus: "blocked",
    }));
  });

  it("finalizes terminal LLM accounting failure without retry or another paid call", async () => {
    const brief = {
      topic: plan.topic,
      region: plan.region,
      engine: "yandex",
      device: "desktop",
      semanticCore: plan.semanticCore,
      sources: plan.sources,
      sourceRefs: [SOURCE],
      serp: [],
      notes: [],
    };
    const briefVersion = {
      ...draftVersion,
      stage: "brief",
      content: brief,
      metadata: {},
      parentVersionId: PLAN_VERSION,
    };
    const planVersion = {
      ...draftVersion,
      id: PLAN_VERSION,
      stage: "plan",
      content: plan,
      metadata: {},
      parentVersionId: null,
    };
    const briefedItem = { ...item, status: "briefed", revision: 1, draftVersionId: VERSION };
    const draftingItem = { ...briefedItem, status: "drafting", revision: 2 };
    mocks.getContentItem.mockReset()
      .mockResolvedValueOnce(briefedItem)
      .mockResolvedValueOnce(draftingItem);
    mocks.getContentVersion.mockImplementation(async (_db, _itemId, versionId) =>
      versionId === VERSION ? briefVersion : planVersion);

    let providerCalls = 0;
    const provider: LlmProvider = {
      name: "accounting-failure-test",
      listModels: async () => [],
      complete: async () => { throw new Error("unexpected plain completion"); },
      completeStructured: async () => {
        providerCalls += 1;
        throw new LlmError("provider_unavailable", "LLM budget settlement failed: null", {
          retryable: false,
        });
      },
    };
    const { store } = createMemoryStore();
    const handler = createContentDraftHandler(store, options({ providerFactory: () => provider }));
    const { job } = createTestContext({ kind: "content_draft", payload: plan });
    const claims = [job];
    const finalized: DbModule.FinalizeUnitInput[] = [];
    const finalizeResults: DbModule.FinalizeUnitResult[] = [];
    const queue = {
      getWorkspaceId: async () => actor.workspaceId,
      withWorkspace: async <T>(_workspaceId: string, operation: () => Promise<T>): Promise<T> => operation(),
      claimJobs: async () => claims.splice(0),
      isCancelRequested: async () => false,
      heartbeat: async () => {},
      heartbeatWorker: async () => {},
      reclaim: async () => ({ requeued: 0, deadJobIds: [], dead: [] }),
      release: async () => {},
      finalize: async (input: DbModule.FinalizeUnitInput) => {
        finalized.push(input);
        const retried = input.status === "failed" && input.errorClass !== null
          && input.errorClass !== undefined
          && errorClassDefinition(input.errorClass).retryable
          && (input.attempts ?? 0) < job.maxAttempts;
        if (retried) claims.push({ ...job, attempts: (input.attempts ?? 0) + 1 });
        const result: DbModule.FinalizeUnitResult = {
          terminal: true,
          retried,
          status: input.status,
          completeness: 1,
          spend: 0,
          refund: 0,
        };
        finalizeResults.push(result);
        return result;
      },
      getRun: async () => null,
      getBilling: async () => null,
      enqueueUnit: async () => "unused",
      failDependents: async () => [],
      notifyJobDead: async () => {},
      notifyRunTerminal: async () => {},
    } as unknown as WorkerQueue;
    const worker = new Worker({
      queue,
      config: {
        ...loadConfig({
          DATABASE_URL: "postgres://test",
          NODE_ENV: "test",
          WORKER_HEARTBEAT_MS: "60000",
          WORKER_RECLAIM_MS: "60000",
          WORKER_POLL_MS: "1",
          WORKER_MAX_CLAIM: "1",
          CONCURRENCY_CRAWL: "1",
          BROWSER_SESSIONS_MAX: "1",
        }),
        lane: "service",
        workerId: "content-accounting-test",
        shutdownGraceMs: 20,
      },
      registry: new HandlerRegistry([handler], handler),
      logger: silentLogger,
    });

    const started = worker.start();
    try {
      await waitFor(() => finalized.length > 0 && worker.inFlight === 0);
    } finally {
      await worker.stop("test");
      await started;
    }

    expect(finalized).toHaveLength(1);
    expect(finalized[0]).toMatchObject({
      status: "failed",
      errorClass: "unknown",
      lastErrorDetail: expect.stringContaining("settlement failed"),
    });
    expect(finalizeResults).toEqual([expect.objectContaining({ retried: false })]);
    expect(providerCalls).toBe(1);
    expect(claims).toHaveLength(0);
  });
});

describe("resolveContentSemanticPlan", () => {
  it("derives semantic core from measured rows only when the caller did not provide it", () => {
    const input = contentProduceInputSchema.parse({ ...plan, semanticCore: [] });
    const result = resolveContentSemanticPlan(input, [{
      phrase: "рост продаж",
      source: "wordstat",
      collectedAt: new Date("2026-11-27T10:00:00.000Z"),
      shows: 120,
      intent: "commercial",
      commerciality: 70,
      competition: 30,
      used: false,
    }], new Date("2026-11-28T12:00:00.000Z"));

    expect(result.plan.semanticCore).toEqual(["рост продаж"]);
    expect(result.semanticPlan?.entries[0]).toMatchObject({ phrase: "рост продаж", intent: "commercial" });
  });

  it("preserves an explicit semantic core and skips inferred planning", () => {
    const input = contentProduceInputSchema.parse(plan);
    const result = resolveContentSemanticPlan(input, [], new Date("2026-11-28T12:00:00.000Z"));

    expect(result).toEqual({ plan: input, semanticPlan: null });
  });
});
