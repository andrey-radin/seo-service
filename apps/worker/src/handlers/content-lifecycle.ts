import { analyzeLinkGraph, detectCannibalization, extractPageFacts, type CannibalizationConflict } from "@seo/core";
import { fetchPage, type FetchResult } from "@seo/crawler";
import {
  CONTENT_LIFECYCLE_PROMPT_VERSION,
  articlePlainText,
  auditNearDuplicate,
  buildContentEditMessages,
  buildLifecycleArticleMessages,
  buildSemanticPagePlan,
  contentArticleSchema,
  contentBriefSchema,
  contentProduceInputSchema,
  evaluateContentGates,
  hasBlockingGateFailure,
  scoreGeoCitability,
  normalizeContentText,
  verifyArticleClaims,
  type ContentArticle,
  type ContentBrief,
  type ContentPlanInput,
  type ContentSource,
  type SemanticPagePlan,
  type SemanticPlanningRow,
} from "@seo/content";
import {
  ContentConflictError,
  appendContentVersion,
  contentHash,
  createContentItem,
  getContentDetail,
  getContentItem,
  getContentPreflightConflicts,
  getContentVersion,
  listContentAssets,
  listContentItems,
  listPublishedDuplicateCandidates,
  listSemanticPlanningRows,
  markContentSourceFailed,
  markContentSourceVerified,
  recordContentRefresh,
  replaceContentFacts,
  replaceKeywordClaims,
  saveContentGateResults,
  transitionContentItem,
  upsertContentSources,
  type Actor,
} from "@seo/db";
import { LlmError, type LlmProvider } from "@seo/llm";
import { JobError, errorClassDefinition, hostOf, type Env } from "@seo/shared";
import { createPageEvidenceSinkFromDir } from "../evidence/page";
import { mapWithConcurrency } from "./concurrency";
import type { ContentCachePort } from "./content";
import type { ContentRunContext, ContentStore } from "./content-store";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";

const PLAN_SCHEMA_VERSION = "content-plan.v1";
const BRIEF_SCHEMA_VERSION = "content-brief.v1";
const ARTICLE_SCHEMA_VERSION = "content-article.v1";
const MAX_FACT_SOURCES = 50;
const FACT_FETCH_CONCURRENCY = 4;

export interface ContentLifecycleHandlerOptions {
  contentStore: ContentStore;
  providerFactory?: (env: Env) => LlmProvider;
  cache?: ContentCachePort;
  resolveModel?: ModelResolver;
  fetchPageImpl?: typeof fetchPage;
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
  internalAllowlist?: readonly string[];
  now?: () => Date;
}

interface ContentArtifacts {
  itemId?: string;
  planVersionId?: string;
  briefVersionId?: string;
  draftVersionId?: string;
  factCheckedVersionId?: string;
  semanticPlan?: SemanticPagePlan | null;
}

function artifactsOf(manifest: Record<string, unknown>): ContentArtifacts {
  const value = manifest.contentArtifacts;
  return value && typeof value === "object" ? value as ContentArtifacts : {};
}

function parsePlan(payload: Record<string, unknown>): ContentPlanInput {
  const parsed = contentProduceInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new JobError("validation", `content lifecycle: ${parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ")}`);
  }
  return parsed.data;
}

export function resolveContentSemanticPlan(
  plan: ContentPlanInput,
  rows: readonly SemanticPlanningRow[],
  now: Date,
): { plan: ContentPlanInput; semanticPlan: SemanticPagePlan | null } {
  if (plan.semanticCore.length > 0) return { plan, semanticPlan: null };
  const semanticPlan = buildSemanticPagePlan(rows, { now });
  return {
    plan: { ...plan, semanticCore: semanticPlan.entries.map((entry) => entry.phrase) },
    semanticPlan,
  };
}

function requireServiceLane(ctx: JobContext, kind: string): void {
  if (ctx.job.lane !== "service") {
    throw new JobError("engine_unavailable", `${kind}: content lifecycle работает только в service-lane`);
  }
}

function requireProject(context: ContentRunContext, plan: ContentPlanInput): void {
  if (plan.projectId !== context.projectId) {
    throw new JobError("validation", "content lifecycle: payload.projectId не совпадает с run");
  }
}

function itemIdFor(plan: ContentPlanInput, context: ContentRunContext): string {
  const artifactId = artifactsOf(context.manifest).itemId;
  if (plan.contentId && artifactId && plan.contentId !== artifactId) {
    throw new JobError("validation", "content lifecycle: contentId не совпадает с артефактом run");
  }
  const itemId = plan.contentId ?? artifactId;
  if (!itemId) throw new JobError("dependency_failed", "content lifecycle: content_plan ещё не создал item");
  return itemId;
}

function parseVersion<T>(
  value: unknown,
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  label: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new JobError("parse_error", `${label}: сохранённая версия не соответствует схеме`);
  return parsed.data;
}

function sourceFromRow(row: {
  externalRef: string;
  url: string;
  title: string;
  excerpt: string;
  publishedAt: Date | string | null;
  checkedAt: Date | string | null;
  license: string | null;
}): ContentSource {
  const publishedAt = row.publishedAt ? new Date(row.publishedAt) : null;
  const checkedAt = row.checkedAt ? new Date(row.checkedAt) : null;
  return {
    id: row.externalRef,
    url: row.url,
    title: row.title,
    excerpt: row.excerpt,
    ...(publishedAt && !Number.isNaN(publishedAt.getTime())
      ? { publishedAt: publishedAt.toISOString().slice(0, 10) }
      : {}),
    ...(checkedAt && !Number.isNaN(checkedAt.getTime()) ? { checkedAt: checkedAt.toISOString() } : {}),
    ...(row.license ? { license: row.license } : {}),
  };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function llmError(error: unknown): JobError {
  if (error instanceof LlmError) {
    const codes = {
      timeout: "timeout",
      rate_limited: "rate_limited",
      budget_exceeded: "llm_budget_exceeded",
      invalid_output: "parse_error",
      bad_request: "validation",
      unauthorized: "token_expired",
      provider_unavailable: "provider_error",
    } as const;
    const mappedCode = codes[error.code];
    // Worker finalization follows the JobError taxonomy, not an instance flag.
    // Keep terminal LLM outcomes terminal even when their usual provider code retries.
    const code = !error.retryable && errorClassDefinition(mappedCode).retryable ? "unknown" : mappedCode;
    return new JobError(code, reasonOf(error), { cause: error });
  }
  return new JobError("provider_error", reasonOf(error), { cause: error });
}

async function markFailed(context: ContentRunContext, itemId: string, expectedStatus: string, revision: number): Promise<void> {
  try {
    await transitionContentItem(context.db, {
      itemId,
      expectedRevision: revision,
      expectedStatus,
      targetStatus: "failed",
    });
  } catch {
    // The original generation error is more useful; a concurrent user transition
    // must not be overwritten by the failure marker.
  }
}

function validateArticleSources(article: ContentArticle, plan: ContentPlanInput, previous?: ContentArticle): void {
  if (article.slug !== plan.slug) {
    throw new JobError("parse_error", "content lifecycle: LLM вернул slug, отличный от плана");
  }
  const known = new Set(plan.sources.map((source) => source.id));
  const returned = new Set(article.citations.flatMap((citation) => citation.sourceIds));
  for (const sourceId of returned) {
    if (!known.has(sourceId)) throw new JobError("parse_error", `content lifecycle: LLM сослался на неизвестный source ${sourceId}`);
  }
  if (previous) {
    const previousSources = new Set(previous.citations.flatMap((citation) => citation.sourceIds));
    for (const sourceId of previousSources) {
      if (!returned.has(sourceId)) {
        throw new JobError("parse_error", `content lifecycle: editor удалил evidence source ${sourceId}`);
      }
    }
  }
}

interface GeneratedArticle {
  article: ContentArticle;
  model: string;
  cached: boolean;
  costUsd: number | null;
}

async function generateArticle(
  ctx: JobContext,
  options: ContentLifecycleHandlerOptions,
  plan: ContentPlanInput,
  brief: ContentBrief,
  previous?: ContentArticle,
): Promise<GeneratedArticle> {
  const provider = options.providerFactory?.(ctx.env) ?? null;
  if (!provider) throw new JobError("engine_unavailable", "content lifecycle: LLM-провайдер не настроен");
  const taskModel = options.resolveModel ? await options.resolveModel("content_generate", ctx.job.runId) : null;
  if (options.resolveModel && taskModel === null) {
    throw new JobError("engine_unavailable", "content lifecycle: нет доступной включённой модели LLM");
  }
  const model = taskModel ?? ctx.env.LLM_MODEL ?? ctx.env.OPENCODE_GO_MODEL;
  const editing = Boolean(previous);
  const promptVersion = editing ? `${CONTENT_LIFECYCLE_PROMPT_VERSION}:edit` : CONTENT_LIFECYCLE_PROMPT_VERSION;
  const messages = editing
    ? buildContentEditMessages(plan, previous!)
    : buildLifecycleArticleMessages(plan, brief);
  const inputHash = contentHash({ phase: editing ? "edit" : "draft", plan, brief, previous: previous ?? null, promptVersion, model });
  const cacheKey = { projectId: plan.projectId, inputHash, promptVersion, model };

  if (options.cache) {
    try {
      const hit = await options.cache.get(cacheKey);
      const parsed = hit ? contentArticleSchema.safeParse(hit.output) : null;
      if (hit && parsed?.success) {
        validateArticleSources(parsed.data, plan, previous);
        return { article: parsed.data, model, cached: true, costUsd: hit.cost };
      }
    } catch (error) {
      ctx.log.warn("content lifecycle cache read failed", { reason: reasonOf(error) });
    }
  }

  let result;
  try {
    result = await provider.completeStructured({
      taskKind: "content_generate",
      schemaName: editing ? "content_edit" : "content_article",
      schema: contentArticleSchema,
      messages,
      options: {
        model,
        temperature: editing ? 0.2 : 0.4,
        maxTokens: Math.min(32_000, Math.max(16_000, plan.wordCount * 6)),
        timeoutMs: 300_000,
      },
      maxRetries: 1,
    });
  } catch (error) {
    throw llmError(error);
  }
  validateArticleSources(result.value, plan, previous);
  if (options.cache) {
    try {
      await options.cache.put({ ...cacheKey, output: result.value, cost: result.completion.costUsd });
    } catch (error) {
      ctx.log.warn("content lifecycle cache write failed", { reason: reasonOf(error) });
    }
  }
  return { article: result.value, model: result.completion.model, cached: false, costUsd: result.completion.costUsd };
}

async function updateArtifacts(ctx: JobContext, store: DomainStore, patch: ContentArtifacts): Promise<void> {
  const run = await ctx.queue.getRun(ctx.job.runId);
  const current = artifactsOf(run?.manifest ?? {});
  await store.updateRunManifest(ctx.job.runId, { contentArtifacts: { ...current, ...patch } });
}

export function createContentPlanHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_plan",
    kinds: ["content_plan"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_plan");
      const inputPlan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, inputPlan);
        const measured = inputPlan.semanticCore.length === 0
          ? await listSemanticPlanningRows(context.db, { projectId: inputPlan.projectId, region: inputPlan.region })
          : [];
        const { plan, semanticPlan } = resolveContentSemanticPlan(
          inputPlan,
          measured,
          options.now?.() ?? new Date(),
        );
        const item = await createContentItem(context.db, context.actor, {
          projectId: plan.projectId,
          contentId: plan.contentId,
          refreshFromVersionId: plan.refreshFromVersionId,
          refreshReason: plan.refreshReason,
          slug: plan.slug,
          primaryUrl: plan.primaryUrl,
          language: plan.language,
          ownerId: plan.ownerId,
        });
        const preflight = await getContentPreflightConflicts(context.db, context.actor, {
          itemId: item.id,
          primaryUrl: plan.primaryUrl,
          clusterId: plan.clusterId,
        });
        const preflightIssues = [
          ...preflight.ownershipConflicts,
          ...preflight.urlConflicts,
          ...preflight.clusterConflicts,
        ];
        if (preflightIssues.length > 0) {
          if (!["published", "rolled_back", "publishing", "blocked"].includes(item.status)) {
            await transitionContentItem(context.db, {
              itemId: item.id,
              expectedRevision: item.revision,
              expectedStatus: item.status,
              targetStatus: "blocked",
            });
          }
          throw new JobError("validation", `content preflight: ${preflightIssues.join("; ")}`);
        }
        const detail = await getContentDetail(context.db, context.actor, item.id);
        const existing = detail.versions.find((version) =>
          version.stage === "plan" && version.contentHash === contentHash(plan) && version.runId === ctx.job.runId);
        if (existing) {
          await updateArtifacts(ctx, store, { itemId: item.id, planVersionId: existing.id, semanticPlan });
          return;
        }

        if (plan.refreshFromVersionId) {
          const source = await getContentVersion(context.db, item.id, plan.refreshFromVersionId);
          if (!source) throw new JobError("validation", "content refresh source version not found");
          if (!["published", "rolled_back", "blocked", "rejected", "failed"].includes(item.status)) {
            throw new ContentConflictError("Refresh can start only from a published, rolled back, blocked, rejected or failed item");
          }
          if (item.status === "published" || item.status === "rolled_back") {
            await transitionContentItem(context.db, {
              itemId: item.id,
              expectedRevision: item.revision,
              expectedStatus: item.status,
              targetStatus: "reserved",
            });
          }
          await recordContentRefresh(context.db, {
            itemId: item.id,
            fromVersionId: source.id,
            reason: plan.refreshReason!,
            trigger: "manual",
          });
        }

        const current = await getContentItem(context.db, context.actor, item.id);
        if (!["planned", "reserved", "blocked", "rejected", "failed"].includes(current.status)) {
          throw new ContentConflictError(`Cannot plan content from status ${current.status}`);
        }
        if (current.status !== "reserved") {
          await transitionContentItem(context.db, {
            itemId: current.id,
            expectedRevision: current.revision,
            expectedStatus: current.status,
            targetStatus: "reserved",
          });
        }
        const reserved = await getContentItem(context.db, context.actor, item.id);
        await upsertContentSources(context.db, { itemId: item.id, sources: plan.sources });
        const appended = await appendContentVersion(context.db, {
          itemId: item.id,
          expectedRevision: reserved.revision,
          expectedStatus: "reserved",
          targetStatus: "reserved",
          stage: "plan",
          content: plan,
          setAsDraft: true,
          schemaVersion: PLAN_SCHEMA_VERSION,
          parentVersionId: plan.refreshFromVersionId ?? null,
          runId: ctx.job.runId,
          actorId: context.actor.userId,
          metadata: { refreshReason: plan.refreshReason ?? null, semanticPlan },
        });
        await updateArtifacts(ctx, store, { itemId: item.id, planVersionId: appended.version.id, semanticPlan });
        ctx.log.info("content plan saved", { itemId: item.id, versionId: appended.version.id });
      });
      return { completeness: 1 };
    },
  };
}

export function createContentBriefHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_brief",
    kinds: ["content_brief"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_brief");
      const plan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, plan);
        const itemId = itemIdFor(plan, context);
        const item = await getContentItem(context.db, context.actor, itemId);
        const detail = await getContentDetail(context.db, context.actor, itemId);
        const existing = detail.versions.find((version) => version.stage === "brief" && version.runId === ctx.job.runId);
        if (existing) {
          await updateArtifacts(ctx, store, { itemId, briefVersionId: existing.id });
          return;
        }
        const planVersion = item.draftVersionId ? await getContentVersion(context.db, itemId, item.draftVersionId) : null;
        if (!planVersion || planVersion.stage !== "plan") throw new JobError("dependency_failed", "content brief: plan version missing");
        const savedPlan = parseVersion(planVersion.content, contentProduceInputSchema, "content plan");
        if (item.status !== "reserved") throw new ContentConflictError(`Cannot build brief from status ${item.status}`);

        const rawBrief = context.manifest.copywritingBrief;
        if (!rawBrief || typeof rawBrief !== "object") {
          throw new JobError("source_unavailable", "content brief: deterministic tz_copywriting result is missing");
        }
        const queries = (rawBrief as { queries?: unknown }).queries;
        const brief = parseVersion({
          topic: savedPlan.topic,
          region: savedPlan.region,
          engine: savedPlan.engine,
          device: savedPlan.device,
          semanticCore: savedPlan.semanticCore,
          sources: savedPlan.sources,
          sourceRefs: savedPlan.sources.map((source) => source.id),
          serp: Array.isArray(queries) ? queries : [],
          notes: [
            ...(Array.isArray((rawBrief as { notes?: unknown }).notes)
              ? (rawBrief as { notes: unknown[] }).notes.filter((note): note is string => typeof note === "string")
              : []),
            ...(Array.isArray(queries) && queries.length === 0 ? ["SERP brief пуст: генерация использует только план и источники"] : []),
          ],
        }, contentBriefSchema, "content brief");
        const appended = await appendContentVersion(context.db, {
          itemId,
          expectedRevision: item.revision,
          expectedStatus: "reserved",
          targetStatus: "briefed",
          stage: "brief",
          content: brief,
          setAsDraft: true,
          schemaVersion: BRIEF_SCHEMA_VERSION,
          promptVersion: null,
          parentVersionId: planVersion.id,
          runId: ctx.job.runId,
          actorId: context.actor.userId,
        });
        await updateArtifacts(ctx, store, { itemId, planVersionId: planVersion.id, briefVersionId: appended.version.id });
      });
      return { completeness: 1 };
    },
  };
}

async function draftContext(
  context: ContentRunContext,
  actor: Actor,
  itemId: string,
): Promise<{ item: Awaited<ReturnType<typeof getContentItem>>; plan: ContentPlanInput; brief: ContentBrief; planVersionId: string; briefVersionId: string }> {
  const item = await getContentItem(context.db, actor, itemId);
  if (!item.draftVersionId) throw new JobError("dependency_failed", "content draft: current version missing");
  const briefVersion = await getContentVersion(context.db, itemId, item.draftVersionId);
  const brief = parseVersion(briefVersion.content, contentBriefSchema, "content brief");
  if (!briefVersion.parentVersionId) throw new JobError("dependency_failed", "content draft: plan parent missing");
  const planVersion = await getContentVersion(context.db, itemId, briefVersion.parentVersionId);
  const plan = parseVersion(planVersion.content, contentProduceInputSchema, "content plan");
  return { item, plan, brief, planVersionId: planVersion.id, briefVersionId: briefVersion.id };
}

export function createContentDraftHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_draft",
    kinds: ["content_draft"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_draft");
      const plan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, plan);
        const itemId = itemIdFor(plan, context);
        const detail = await getContentDetail(context.db, context.actor, itemId);
        const existing = detail.versions.find((version) =>
          version.stage === "draft" && version.runId === ctx.job.runId && version.metadata.editor !== true);
        if (existing) {
          await updateArtifacts(ctx, store, { itemId, draftVersionId: existing.id });
          return;
        }
        const loaded = await draftContext(context, context.actor, itemId);
        if (loaded.item.status !== "briefed") throw new ContentConflictError(`Cannot draft from status ${loaded.item.status}`);
        await transitionContentItem(context.db, {
          itemId,
          expectedRevision: loaded.item.revision,
          expectedStatus: "briefed",
          targetStatus: "drafting",
        });
        const drafting = await getContentItem(context.db, context.actor, itemId);
        let generated: GeneratedArticle;
        try {
          generated = await generateArticle(ctx, options, loaded.plan, loaded.brief);
        } catch (error) {
          await markFailed(context, itemId, "drafting", drafting.revision);
          throw error;
        }
        const appended = await appendContentVersion(context.db, {
          itemId,
          expectedRevision: drafting.revision,
          expectedStatus: "drafting",
          targetStatus: "draft",
          stage: "draft",
          content: generated.article,
          setAsDraft: true,
          schemaVersion: ARTICLE_SCHEMA_VERSION,
          promptVersion: CONTENT_LIFECYCLE_PROMPT_VERSION,
          model: generated.model,
          parentVersionId: loaded.briefVersionId,
          runId: ctx.job.runId,
          actorId: context.actor.userId,
          metadata: {
            planVersionId: loaded.planVersionId,
            briefVersionId: loaded.briefVersionId,
            cached: generated.cached,
            costUsd: generated.costUsd,
          },
        });
        await updateArtifacts(ctx, store, { itemId, draftVersionId: appended.version.id });
      });
      return { completeness: 1 };
    },
  };
}

export function createContentEditHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_edit",
    kinds: ["content_edit"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_edit");
      const plan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, plan);
        const itemId = itemIdFor(plan, context);
        const detail = await getContentDetail(context.db, context.actor, itemId);
        const existing = detail.versions.find((version) =>
          version.stage === "draft" && version.metadata.editor === true && version.runId === ctx.job.runId);
        if (existing) {
          await updateArtifacts(ctx, store, { itemId, draftVersionId: existing.id });
          return;
        }
        const item = await getContentItem(context.db, context.actor, itemId);
        if (!item.draftVersionId) throw new JobError("dependency_failed", "content edit: draft missing");
        const draftVersion = await getContentVersion(context.db, itemId, item.draftVersionId);
        const article = parseVersion(draftVersion.content, contentArticleSchema, "content draft");
        if (item.status !== "draft") throw new ContentConflictError(`Cannot edit from status ${item.status}`);
        const planVersionId = typeof draftVersion.metadata.planVersionId === "string"
          ? draftVersion.metadata.planVersionId
          : draftVersion.parentVersionId;
        const briefVersionId = typeof draftVersion.metadata.briefVersionId === "string"
          ? draftVersion.metadata.briefVersionId
          : draftVersion.parentVersionId;
        if (!planVersionId || !briefVersionId) throw new JobError("dependency_failed", "content edit: lineage missing");
        const planVersion = await getContentVersion(context.db, itemId, planVersionId);
        const briefVersion = await getContentVersion(context.db, itemId, briefVersionId);
        const savedPlan = parseVersion(planVersion.content, contentProduceInputSchema, "content plan");
        const brief = parseVersion(briefVersion.content, contentBriefSchema, "content brief");
        let generated: GeneratedArticle;
        try {
          generated = await generateArticle(ctx, options, savedPlan, brief, article);
        } catch (error) {
          await markFailed(context, itemId, "draft", item.revision);
          throw error;
        }
        const appended = await appendContentVersion(context.db, {
          itemId,
          expectedRevision: item.revision,
          expectedStatus: "draft",
          targetStatus: "fact_check",
          stage: "draft",
          content: generated.article,
          setAsDraft: true,
          schemaVersion: ARTICLE_SCHEMA_VERSION,
          promptVersion: `${CONTENT_LIFECYCLE_PROMPT_VERSION}:edit`,
          model: generated.model,
          parentVersionId: draftVersion.id,
          runId: ctx.job.runId,
          actorId: context.actor.userId,
          metadata: {
            editor: true,
            planVersionId,
            briefVersionId,
            cached: generated.cached,
            costUsd: generated.costUsd,
          },
        });
        await updateArtifacts(ctx, store, { itemId, draftVersionId: appended.version.id });
      });
      return { completeness: 1 };
    },
  };
}

function isHtml(page: FetchResult): boolean {
  if (page.truncated) return false;
  const type = page.contentType?.toLowerCase() ?? "";
  return type.includes("text/html") || type.includes("application/xhtml+xml") || type.length === 0;
}

function countOccurrences(words: readonly string[], phrase: string): number {
  const needle = normalizeContentText(phrase);
  if (needle.length === 0 || needle.length > words.length) return 0;
  let count = 0;
  for (let index = 0; index <= words.length - needle.length; index += 1) {
    if (needle.every((word, offset) => words[index + offset] === word)) count += 1;
  }
  return count;
}

export function createContentFactCheckHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_fact_check",
    kinds: ["content_fact_check"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_fact_check");
      const plan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, plan);
        const itemId = itemIdFor(plan, context);
        const detail = await getContentDetail(context.db, context.actor, itemId);
        const existing = detail.versions.find((version) => version.stage === "fact_checked" && version.runId === ctx.job.runId);
        if (existing) {
          await updateArtifacts(ctx, store, { itemId, factCheckedVersionId: existing.id });
          return;
        }
        const item = await getContentItem(context.db, context.actor, itemId);
        if (!item.draftVersionId) throw new JobError("dependency_failed", "content fact check: draft missing");
        const draftVersion = await getContentVersion(context.db, itemId, item.draftVersionId);
        const article = parseVersion(draftVersion.content, contentArticleSchema, "content draft");
        if (item.status !== "fact_check") throw new ContentConflictError(`Cannot fact-check from status ${item.status}`);
        const planVersionId = typeof draftVersion.metadata.planVersionId === "string" ? draftVersion.metadata.planVersionId : null;
        if (!planVersionId) throw new JobError("dependency_failed", "content fact check: plan lineage missing");
        const planVersion = await getContentVersion(context.db, itemId, planVersionId);
        const savedPlan = parseVersion(planVersion.content, contentProduceInputSchema, "content plan");

        const sink = createPageEvidenceSinkFromDir({ evidenceDir: ctx.env.EVIDENCE_DIR, recorder: store });
        const loader = options.fetchPageImpl ?? fetchPage;
        await mapWithConcurrency(detail.sources.slice(0, MAX_FACT_SOURCES), FACT_FETCH_CONCURRENCY, async (row) => {
          if (ctx.signal.aborted) throw new JobError("cancelled", "content fact check aborted");
          try {
            const page = await loader(row.url, {
              timeoutMs: ctx.env.CRAWL_TIMEOUT_MS,
              maxBytes: ctx.env.CRAWL_MAX_BYTES,
              userAgent: ctx.env.CRAWL_USER_AGENT,
              signal: ctx.signal,
              resolveHost: options.resolveHost,
              internalAllowlist: options.internalAllowlist,
            });
            if (page.status < 200 || page.status >= 300 || !isHtml(page)) {
              throw new Error(`source returned status ${page.status} or non-HTML/truncated content`);
            }
            const facts = extractPageFacts(page.body, page.finalUrl, { contentType: page.contentType });
            const excerpt = normalizeContentText(row.excerpt);
            if (excerpt.length === 0 || countOccurrences(normalizeContentText(facts.text), row.excerpt) === 0) {
              throw new Error("source excerpt was not found in the fetched page text");
            }
            const evidence = await sink.record(page);
            if (!evidence) throw new Error("source evidence was not recorded");
            await markContentSourceVerified(context.db, { sourceId: row.id, evidenceSha256: evidence.sha256 });
          } catch (error) {
            await markContentSourceFailed(context.db, { sourceId: row.id, reason: reasonOf(error) });
            ctx.log.warn("content source verification failed", { sourceId: row.externalRef, reason: reasonOf(error) });
          }
        });

        const refreshed = await getContentDetail(context.db, context.actor, itemId);
        const sources = refreshed.sources.map(sourceFromRow);
        const verifiedSourceIds = refreshed.sources.filter((source) => source.verificationStatus === "verified").map((source) => source.externalRef);
        const verification = verifyArticleClaims(article, sources, verifiedSourceIds);
        const unsupported = new Set(verification.unsupported);
        const unknown = new Set(verification.unknownSources);
        const stale = new Set(verification.staleSources);
        const facts = verification.claims.map((claim) => {
          const citations = article.citations.filter((citation) => {
            return countOccurrences(normalizeContentText(citation.claim), claim) > 0
              || countOccurrences(normalizeContentText(claim), citation.claim) > 0;
          });
          const sourceIds = [...new Set(citations.flatMap((citation) => citation.sourceIds))];
          const status = unsupported.has(claim)
            ? stale.size > 0 && sourceIds.some((id) => stale.has(id))
              ? "stale"
              : unknown.size > 0 && sourceIds.some((id) => unknown.has(id))
                ? "unverified"
                : "unsupported"
            : "supported";
          const evidenceRefs = refreshed.sources
            .filter((source) => sourceIds.includes(source.externalRef) && source.evidenceSha256)
            .map((source) => source.evidenceSha256!);
          return { claim, sourceIds, status: status as "supported" | "unsupported" | "unverified" | "stale", evidenceRefs };
        });
        const articleWords = normalizeContentText(articlePlainText(article));
        const keywordClaims = savedPlan.semanticCore.map((phrase) => {
          const occurrences = countOccurrences(articleWords, phrase);
          return { phrase, required: true, present: occurrences > 0, occurrences };
        });
        const geoCitability = scoreGeoCitability(article, {
          lastmod: savedPlan.lastmod ?? null,
          checkedAt: options.now?.() ?? new Date(),
        });
        const appended = await appendContentVersion(context.db, {
          itemId,
          expectedRevision: item.revision,
          expectedStatus: "fact_check",
          targetStatus: "review",
          stage: "fact_checked",
          content: article,
          setAsDraft: true,
          schemaVersion: ARTICLE_SCHEMA_VERSION,
          promptVersion: draftVersion.promptVersion,
          model: draftVersion.model,
          parentVersionId: draftVersion.id,
          runId: ctx.job.runId,
          actorId: context.actor.userId,
          metadata: {
            planVersionId,
            geoCitability,
            factCheck: {
              ...verification,
              verifiedSourceIds,
              checkedAt: (options.now?.() ?? new Date()).toISOString(),
            },
          },
        });
        await replaceContentFacts(context.db, { itemId, versionId: appended.version.id, facts });
        await replaceKeywordClaims(context.db, { versionId: appended.version.id, claims: keywordClaims });
        await updateArtifacts(ctx, store, { itemId, factCheckedVersionId: appended.version.id });
        ctx.log.info("content fact check saved", { itemId, claims: facts.length, unsupported: verification.unsupported.length });
      });
      return { completeness: 1 };
    },
  };
}

export function relevantCannibalizationConflicts(
  conflicts: readonly CannibalizationConflict[],
  input: { primaryUrl?: string; slug: string; phrases: readonly string[] },
): CannibalizationConflict[] {
  const paths = new Set<string>([`/${input.slug.replace(/^\/+|\/+$/gu, "")}`]);
  if (input.primaryUrl) {
    try { paths.add(new URL(input.primaryUrl).pathname.replace(/\/+$/u, "") || "/"); } catch { /* keep slug path */ }
  }
  const phrases = new Set(input.phrases.map((phrase) => phrase.trim().toLocaleLowerCase()).filter(Boolean));
  return conflicts.filter((conflict) =>
    phrases.has(conflict.phrase.trim().toLocaleLowerCase())
    || conflict.urls.some((url) => {
      try { return paths.has(new URL(url, "https://seo-center.invalid").pathname.replace(/\/+$/u, "") || "/"); }
      catch { return false; }
    }),
  );
}

export function createContentGateHandler(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler {
  return {
    id: "content_gate",
    kinds: ["content_gate"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_gate");
      const plan = parsePlan(ctx.job.payload);
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, plan);
        const itemId = itemIdFor(plan, context);
        const item = await getContentItem(context.db, context.actor, itemId);
        if (item.status === "blocked") return;
        if (item.status !== "review" || !item.draftVersionId) {
          throw new ContentConflictError(`Cannot evaluate gates from status ${item.status}`);
        }
        const version = await getContentVersion(context.db, itemId, item.draftVersionId);
        if (version.stage !== "fact_checked") throw new JobError("dependency_failed", "content gate: fact-checked version required");
        const article = parseVersion(version.content, contentArticleSchema, "fact-checked article");
        const detail = await getContentDetail(context.db, context.actor, itemId);
        const planVersionId = typeof version.metadata.planVersionId === "string" ? version.metadata.planVersionId : null;
        if (!planVersionId) throw new JobError("dependency_failed", "content gate: plan lineage missing");
        const savedPlan = parseVersion(
          (await getContentVersion(context.db, itemId, planVersionId)).content,
          contentProduceInputSchema,
          "content plan",
        );
        const sources = detail.sources.map(sourceFromRow);
        const verifiedSourceIds = detail.sources.filter((source) => source.verificationStatus === "verified").map((source) => source.externalRef);
        const duplicates = await listPublishedDuplicateCandidates(context.db, { projectId: item.projectId, excludeItemId: itemId });
        const duplicateMatches = [];
        for (const candidate of duplicates) {
          const candidateVersion = await getContentVersion(context.db, candidate.id, candidate.versionId);
          const candidateArticle = parseVersion(candidateVersion.content, contentArticleSchema, "published duplicate candidate");
          duplicateMatches.push(...auditNearDuplicate(
            {
              id: itemId,
              url: savedPlan.primaryUrl ?? savedPlan.slug,
              title: article.title,
              mainText: articlePlainText(article),
            },
            [{
              id: candidate.id,
              url: candidate.url ?? candidate.id,
              title: candidateArticle.title,
              mainText: articlePlainText(candidateArticle),
            }],
          ));
        }
        const ownershipConflicts: string[] = [];
        if (savedPlan.primaryUrl) {
          const projectDomain = await store.getProjectDomain(item.projectId);
          const primaryHost = hostOf(savedPlan.primaryUrl);
          if (projectDomain && primaryHost && primaryHost !== projectDomain && !primaryHost.endsWith(`.${projectDomain}`)) {
            ownershipConflicts.push(`${primaryHost} != ${projectDomain}`);
          }
        }
        const siblings = await listContentItems(context.db, context.actor, item.projectId, 200);
        const urlConflicts = siblings.filter((sibling) => sibling.id !== itemId && sibling.slug === article.slug).map((sibling) => sibling.id);
        const assets = (await listContentAssets(context.db, { itemId }))
          .filter((asset) => asset.versionId === null || asset.versionId === version.id)
          .map((asset) => ({
            id: asset.id,
            kind: asset.kind as "cover" | "inline",
            alt: asset.alt,
            license: asset.license,
            mimeType: asset.mimeType,
            width: asset.width,
            height: asset.height,
            status: asset.status as "ready" | "missing" | "invalid",
          }));
        const positionSnapshots = await store.listPositionSnapshots({ projectId: item.projectId, windowDays: 56 });
        const keywordTargets = await store.listProjectKeywordTargets(item.projectId);
        const cannibalization = detectCannibalization({
          positions: positionSnapshots,
          targets: keywordTargets.map((target) => ({
            keywordId: target.keywordId,
            url: target.url,
            isPrimary: target.isPrimary,
          })),
          windowDays: 56,
        });
        const cannibalizationConflicts = relevantCannibalizationConflicts(cannibalization.conflicts, {
          ...(savedPlan.primaryUrl ? { primaryUrl: savedPlan.primaryUrl } : {}),
          slug: savedPlan.slug,
          phrases: [...article.keyPhrases, ...savedPlan.semanticCore, savedPlan.topic],
        });
        const crawlGraph = await store.getLatestCrawlGraph(item.projectId);
        const internalLinkPlan = crawlGraph
          ? analyzeLinkGraph({
              pages: crawlGraph.pages,
              links: crawlGraph.links,
              startUrl: crawlGraph.pages[0]?.url ?? null,
              ...(savedPlan.primaryUrl ? { targets: [savedPlan.primaryUrl] } : {}),
            })
          : null;
        const gates = evaluateContentGates({
          article,
          sources,
          verifiedSourceIds,
          targetWordCount: savedPlan.wordCount,
          ownershipConflicts,
          urlConflicts,
          duplicateMatches,
          cannibalizationConflicts,
          assets,
          ...(internalLinkPlan ? { internalLinkPlan } : {}),
          ...(savedPlan.authorName ? {
            author: {
              name: savedPlan.authorName,
              ...(savedPlan.authorRole ? { role: savedPlan.authorRole } : {}),
              ...(savedPlan.authorProfileUrl ? { profileUrl: savedPlan.authorProfileUrl } : {}),
            },
          } : {}),
          ...(savedPlan.lastmod ? { lastmod: savedPlan.lastmod } : {}),
          normativeSourceIds: sources
            .filter((source) => /(?:\.gov(?:\.|$)|\.edu(?:\.|$)|gost\.ru|w3\.org|developer\.mozilla\.org|support\.google\.com|yandex\.ru\/support)/iu.test(source.url))
            .map((source) => source.id),
          releaseReady: false,
        });
        await saveContentGateResults(context.db, {
          itemId,
          versionId: version.id,
          results: gates.map((gate) => ({ ...gate, evidenceRefs: [...gate.evidenceRefs] })),
        });
        if (hasBlockingGateFailure(gates)) {
          await transitionContentItem(context.db, {
            itemId,
            expectedRevision: item.revision,
            expectedStatus: "review",
            targetStatus: "blocked",
          });
        }
        await updateArtifacts(ctx, store, { itemId, factCheckedVersionId: version.id });
        ctx.log.info("content gates evaluated", {
          itemId,
          blocking: hasBlockingGateFailure(gates),
          failed: gates.filter((gate) => gate.status === "fail").map((gate) => gate.gateId),
        });
      });
      return { completeness: 1 };
    },
  };
}

export function createContentLifecycleHandlers(
  store: DomainStore,
  options: ContentLifecycleHandlerOptions,
): JobHandler[] {
  return [
    createContentPlanHandler(store, options),
    createContentBriefHandler(store, options),
    createContentDraftHandler(store, options),
    createContentEditHandler(store, options),
    createContentFactCheckHandler(store, options),
    createContentGateHandler(store, options),
  ];
}
