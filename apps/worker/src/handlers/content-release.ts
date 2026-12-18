import { createHash } from "node:crypto";
import {
  articlePlainText,
  articleToMdx,
  contentArticleSchema,
  type ContentArticle,
} from "@seo/content";
import { extractPageFacts } from "@seo/core";
import {
  CrawlAbortedError,
  CrawlFetchError,
  DEFAULT_USER_AGENT,
  fetchPage,
  isAllowedByRobots,
  parseRobots,
  robotsUrlFor,
  type FetchResult,
  type Transport,
} from "@seo/crawler";
import {
  ContentConflictError,
  ContentValidationError,
  NotFoundError,
  contentHash,
  createPublication,
  finishPublicationAttempt,
  getContentDetail,
  getContentItem,
  getContentVersion,
  getPublicationContext,
  markPublicationFailed,
  markPublicationPrOpen,
  markPublicationPublished,
  markPublicationVerifying,
  preparePublicationArtifact,
  restartPublication,
  startPublicationAttempt,
  withPublicationCredential,
  type PublicationCredentialResolver,
  type PublicationContext,
} from "@seo/db";
import {
  createGithubPullRequest,
  getGithubPullRequestStatus,
  normalizeGithubContentPath,
  GithubPrError,
  type GithubPrInput,
  type GithubPrResult,
} from "@seo/integrations";
import { JobError, loadMasterKey, normalizeText, uuidSchema } from "@seo/shared";
import { z } from "zod";
import type { ContentRunContext, ContentStore } from "./content-store";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

const RELEASE_SCHEMA_VERSION = "content-article.v1";
const MAX_REDIRECTS = 5;
const ROBOTS_MAX_BYTES = 512 * 1024;

const releaseIdentitySchema = z.object({
  contentId: uuidSchema,
  versionId: uuidSchema,
  targetId: uuidSchema,
  publicationId: uuidSchema.optional(),
}).strict();

export const contentPublishPayloadSchema = releaseIdentitySchema.extend({
  operation: z.literal("publish").optional(),
}).strict();

export const contentRollbackPayloadSchema = releaseIdentitySchema.extend({
  operation: z.literal("rollback"),
  reason: z.string().trim().max(2_000).optional(),
}).strict();

export const contentVerifyPayloadSchema = releaseIdentitySchema.extend({
  operation: z.literal("verify").optional(),
  publicationId: uuidSchema,
}).strict();

type PublishPayload = z.infer<typeof contentPublishPayloadSchema>;
type RollbackPayload = z.infer<typeof contentRollbackPayloadSchema>;
type ReleasePayload = PublishPayload | RollbackPayload;

export interface ContentReleaseHandlerOptions {
  contentStore: ContentStore;
  openPullRequest?: typeof createGithubPullRequest;
  readPullRequest?: typeof getGithubPullRequestStatus;
  transport?: Transport;
  resolveCredential?: PublicationCredentialResolver;
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
  /** Test/staging escape hatch; production defaults to no internal hosts. */
  internalAllowlist?: readonly string[];
  now?: () => Date;
  /** Для записи отчётов вида drift-check в manifest запуска. */
  store?: DomainStore;
}

export interface LiveVerificationInput {
  url: string;
  article: ContentArticle;
  transport?: Transport;
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
  internalAllowlist?: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
}

export interface LiveVerificationResult {
  liveUrl: string;
  canonical: string;
  title: string;
  description: string;
  /** H1 и объём — база для drift-мониторинга опубликованных страниц. */
  h1: string[];
  wordCount: number;
  /** Все слова страницы — baseline для drift-check объёма. */
  pageWordCount: number;
  expectedContentDigest: string;
  renderedContentDigest: string;
}

export class ContentVerificationError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = "ContentVerificationError";
    this.retryable = retryable;
  }
}

function retryableHttpStatus(status: number): boolean {
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

function retryableCrawlError(error: CrawlFetchError): boolean {
  return error.kind === "network" || error.kind === "timeout";
}

function requireServiceLane(ctx: JobContext, kind: string): void {
  if (ctx.job.lane !== "service") {
    throw new JobError("engine_unavailable", `${kind}: content release работает только в service-lane`);
  }
}

function parsePayload<T>(
  payload: Record<string, unknown>,
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  label: string,
): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new JobError("validation", `${label}: invalid payload`);
  return parsed.data;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(token|access_token|api[_-]?key|secret|password)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1=[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]+\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted]");
}

function reasonOf(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error));
}

function redactError(error: unknown, token: string): Error {
  let reason = reasonOf(error);
  if (token) reason = reason.split(token).join("[redacted]").split(encodeURIComponent(token)).join("[redacted]");
  const sanitized = new Error(reason);
  sanitized.name = error instanceof Error ? error.name : "Error";
  return sanitized;
}

function redactGithubError(error: unknown, token: string): Error {
  const sanitized = redactError(error, token);
  if (error instanceof GithubPrError) return new GithubPrError(sanitized.message, error.status, error.retryable);
  return sanitized;
}

function requireLineage(context: ContentRunContext, contentId: string): void {
  const artifacts = context.manifest.contentArtifacts;
  if (artifacts && typeof artifacts === "object") {
    const itemId = (artifacts as { itemId?: unknown }).itemId;
    if (typeof itemId === "string" && itemId !== contentId) {
      throw new JobError("validation", "content release: contentId не совпадает с артефактом run");
    }
  }
}

function normalizedUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.toString();
}

/** liveUrl is the public root corresponding to the target's repository contentPath. */
export function publicationLiveUrl(
  target: Pick<PublicationContext["target"], "liveUrl">,
  item: Pick<PublicationContext["item"], "slug">,
): string {
  const url = new URL(target.liveUrl);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new ContentValidationError("Publication liveUrl must be HTTP(S) without credentials");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${encodeURIComponent(item.slug)}/`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const point = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    if (code.startsWith("#")) {
      const point = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    return named[code.toLowerCase()] ?? entity;
  });
}

export function verifyWords(value: string): string[] {
  return normalizeText(decodeHtmlEntities(value)).toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function digestWords(words: readonly string[]): string {
  return createHash("sha256").update(words.join(" ")).digest("hex");
}

function containsWords(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0) return -1;
  for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    if (needle.every((word, offset) => haystack[index + offset] === word)) return index;
  }
  return -1;
}

export function hasNoindex(headers: Record<string, string>, metaRobots: string | null): boolean {
  const values = [headers["x-robots-tag"] ?? "", metaRobots ?? ""];
  return values.some((value) => value.toLowerCase().split(/[\s,]+/).some((token) => token === "noindex" || token === "none"));
}

/**
 * Real release decision logic. Only the transport is injectable: URL policy,
 * DNS pinning and per-hop redirect validation always run in the real crawler.
 */
export async function verifyLivePublication(input: LiveVerificationInput): Promise<LiveVerificationResult> {
  const userAgent = input.userAgent ?? DEFAULT_USER_AGENT;
  const policy = {
    transport: input.transport,
    resolveHost: input.resolveHost,
    internalAllowlist: input.internalAllowlist,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    maxBytes: input.maxBytes,
    userAgent,
    maxRedirects: 0,
  };
  try {
    const robotsByOrigin = new Map<string, ReturnType<typeof parseRobots> | null>();
    const loadRobots = async (url: string): Promise<ReturnType<typeof parseRobots> | null> => {
      const robotsUrl = robotsUrlFor(url);
      const origin = new URL(robotsUrl).origin;
      const cached = robotsByOrigin.get(origin);
      if (cached !== undefined) return cached;
      let robots: ReturnType<typeof parseRobots> | null;
      try {
        const response = await fetchPage(robotsUrl, { ...policy, maxBytes: ROBOTS_MAX_BYTES });
        if (response.status === 404 || response.status === 410) {
          robots = null;
        } else {
          if (!response.ok || response.truncated) throw new ContentVerificationError(`robots.txt returned status ${response.status}`, retryableHttpStatus(response.status));
          robots = parseRobots(response.body);
        }
      } catch (error) {
        if (error instanceof CrawlAbortedError || error instanceof ContentVerificationError) throw error;
        throw new ContentVerificationError(`Unable to verify robots.txt: ${reasonOf(error)}`, error instanceof CrawlFetchError && retryableCrawlError(error));
      }
      robotsByOrigin.set(origin, robots);
      return robots;
    };

    let currentUrl = input.url;
    let page: FetchResult | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const robots = await loadRobots(currentUrl);
      if (!isAllowedByRobots(robots, currentUrl, userAgent)) {
        throw new ContentVerificationError("Live URL is disallowed by robots.txt");
      }
      page = await fetchPage(currentUrl, policy);
      const location = page.headers.location;
      if ([301, 302, 303, 307, 308].includes(page.status) && location) {
        if (hop === MAX_REDIRECTS) throw new ContentVerificationError("Live response exceeded redirect limit");
        currentUrl = new URL(location, page.finalUrl).toString();
        continue;
      }
      break;
    }
    if (!page) throw new ContentVerificationError("Live response was not fetched");
    if (page.status < 200 || page.status >= 300) {
      throw new ContentVerificationError(`Live status ${page.status}`, retryableHttpStatus(page.status));
    }
    if (page.truncated) throw new ContentVerificationError("Live response was truncated");
    const contentType = page.contentType?.toLowerCase() ?? "";
    if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      throw new ContentVerificationError("Live response is not HTML");
    }
    if (normalizedUrl(page.finalUrl) !== normalizedUrl(input.url)) {
      throw new ContentVerificationError("Live final URL does not match the publication target");
    }
    const facts = extractPageFacts(page.body, page.finalUrl, { contentType: page.contentType });
    if (!facts.canonical || normalizedUrl(new URL(facts.canonical, page.finalUrl).toString()) !== normalizedUrl(input.url)) {
      throw new ContentVerificationError("Live canonical does not match the publication target");
    }
    const expectedTitle = verifyWords(input.article.title);
    if (expectedTitle.length === 0 || verifyWords(facts.title ?? "").join(" ") !== expectedTitle.join(" ")) {
      throw new ContentVerificationError("Live title does not match the exact content version");
    }
    if (!facts.h1.some((heading) => verifyWords(heading).join(" ") === expectedTitle.join(" "))) {
      throw new ContentVerificationError("Live H1 does not match the exact content version");
    }
    const expectedDescription = verifyWords(input.article.metaDescription);
    if (expectedDescription.length === 0 || verifyWords(facts.description ?? "").join(" ") !== expectedDescription.join(" ")) {
      throw new ContentVerificationError("Live metadata description does not match the exact content version");
    }
    if (hasNoindex(page.headers, facts.metaRobots)) throw new ContentVerificationError("Live page is marked noindex");

    const expectedWords = verifyWords(articlePlainText(input.article));
    if (expectedWords.length < 10) throw new ContentVerificationError("Expected article content is too short");
    const pageWords = verifyWords(facts.text);
    const offset = containsWords(pageWords, expectedWords);
    if (offset < 0) throw new ContentVerificationError("Live rendered content does not match the exact content version");
    const renderedWords = pageWords.slice(offset, offset + expectedWords.length);
    const expectedContentDigest = digestWords(expectedWords);
    const renderedContentDigest = digestWords(renderedWords);
    if (renderedContentDigest !== expectedContentDigest) throw new ContentVerificationError("Live content digest mismatch");

    return {
      liveUrl: page.finalUrl,
      canonical: facts.canonical,
      title: facts.title!,
      description: facts.description!,
      h1: facts.h1,
      wordCount: renderedWords.length,
      pageWordCount: pageWords.length,
      expectedContentDigest,
      renderedContentDigest,
    };
  } catch (error) {
    if (error instanceof CrawlAbortedError || error instanceof ContentVerificationError) throw error;
    const retryable = error instanceof CrawlFetchError && retryableCrawlError(error);
    throw new ContentVerificationError(reasonOf(error), retryable);
  }
}

async function loadArticle(
  context: ContentRunContext,
  itemId: string,
  versionId: string,
): Promise<{ item: PublicationContext["item"]; version: PublicationContext["version"]; article: ContentArticle }> {
  const item = await getContentItem(context.db, context.actor, itemId);
  if (item.projectId !== context.projectId) throw new JobError("validation", "content release: item project не совпадает с run");
  const version = await getContentVersion(context.db, itemId, versionId);
  if (version.itemId !== itemId || version.workspaceId !== context.actor.workspaceId || version.stage !== "fact_checked") {
    throw new JobError("validation", "content release: exact fact-checked version required");
  }
  if (version.schemaVersion !== RELEASE_SCHEMA_VERSION || version.contentHash !== contentHash(version.content)) {
    throw new JobError("validation", "content release: version schema/hash mismatch");
  }
  const parsed = contentArticleSchema.safeParse(version.content);
  if (!parsed.success || parsed.data.slug !== item.slug) {
    throw new JobError("parse_error", "content release: saved version is not the exact item article");
  }
  return { item, version, article: parsed.data };
}

function assertReleaseState(
  operation: "publish" | "rollback",
  item: PublicationContext["item"],
  versionId: string,
): void {
  if (operation === "publish") {
    if (item.draftVersionId !== versionId) throw new ContentConflictError("Only the exact current draft can be published");
    if (!["approved", "publishing", "published"].includes(item.status)) {
      throw new ContentConflictError("Content is not approved for publication");
    }
    return;
  }
  if (!["published", "publishing"].includes(item.status)) throw new ContentConflictError("Rollback requires a published item");
  if (item.status === "published" && (!item.liveVersionId || item.liveVersionId === versionId)) {
    throw new ContentConflictError("Rollback version must differ from the current live version");
  }
}

function releaseIdempotencyKey(operation: "publish" | "rollback", versionId: string, targetId: string): string {
  return `content:${operation}:${versionId}:${targetId}`;
}

function releaseError(error: unknown): JobError {
  if (error instanceof JobError) return error;
  const cause = new Error(reasonOf(error));
  if (error instanceof ContentConflictError || error instanceof ContentValidationError
    || (error instanceof ContentVerificationError && !error.retryable)) {
    return new JobError("validation", reasonOf(error), { cause });
  }
  if (error instanceof NotFoundError) return new JobError("dependency_failed", reasonOf(error), { cause });
  return new JobError("provider_error", reasonOf(error), { cause });
}

const RETRYABLE_JOB_CODES = new Set(["provider_error", "network_error", "timeout", "rate_limited", "source_unavailable", "engine_unavailable"]);

function retryableReleaseError(error: unknown, aborted: boolean): boolean {
  if (aborted || (error instanceof JobError && error.code === "cancelled")) return true;
  if (error instanceof ContentVerificationError) return error.retryable;
  if (error instanceof GithubPrError) return error.retryable;
  if (error instanceof JobError) return RETRYABLE_JOB_CODES.has(error.code);
  return false;
}

async function enqueueVerification(ctx: JobContext, publicationId: string, payload: ReleasePayload): Promise<void> {
  try {
    await ctx.queue.enqueueUnit({
      runId: ctx.job.runId,
      kind: "content_verify",
      payload: {
        contentId: payload.contentId,
        versionId: payload.versionId,
        targetId: payload.targetId,
        publicationId,
      },
      dependsOn: [ctx.job.id],
      idempotencyKey: `content:verify:${publicationId}`,
      costEstimate: 0,
    });
  } catch (error) {
    // The queue's unique key is scoped to this run and publication. A retry
    // after a committed insert/lost response is already scheduled; any other
    // uniqueness violation is not safe to mistake for success.
    const violation = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
    if ((violation.code === "23505" || violation.cause?.code === "23505")
      && (violation.constraint === "jobs_run_idempotency_uq" || violation.cause?.constraint === "jobs_run_idempotency_uq")) {
      return;
    }
    throw error;
  }
}

async function performRelease(
  ctx: JobContext,
  options: ContentReleaseHandlerOptions,
  payload: ReleasePayload,
  operation: "publish" | "rollback",
): Promise<void> {
  await options.contentStore.withRun(ctx.job.runId, async (context) => {
    requireLineage(context, payload.contentId);
    const loaded = await loadArticle(context, payload.contentId, payload.versionId);
    const created = await createPublication(context.db, context.actor, {
      itemId: loaded.item.id,
      versionId: loaded.version.id,
      targetId: payload.targetId,
      operation,
      idempotencyKey: releaseIdempotencyKey(operation, loaded.version.id, payload.targetId),
    }).catch((error: unknown) => {
      // Creation is atomic: validation failures have no publication state to
      // restore, but must retain the non-retryable worker error taxonomy.
      throw releaseError(error);
    });
    let itemRevision = created.itemRevision;
    let release: PublicationContext;
    try {
      const initial = await getPublicationContext(context.db, context.actor, {
        publicationId: created.publication.id,
        itemId: payload.contentId,
        versionId: payload.versionId,
        targetId: payload.targetId,
        operation,
        validateCredential: false,
      });
      if (["published", "rolled_back"].includes(initial.publication.status)) return;
      // New operations were validated atomically by createPublication. Existing
      // terminal retries returned above; active/failed retries must still name
      // the exact draft or a different rollback version.
      assertReleaseState(operation, initial.item, loaded.version.id);
      release = await getPublicationContext(context.db, context.actor, {
        publicationId: initial.publication.id,
        itemId: payload.contentId,
        versionId: payload.versionId,
        targetId: payload.targetId,
        operation,
      });
    } catch (error) {
      await markPublicationFailed(context.db, {
        publicationId: created.publication.id,
        expectedItemRevision: itemRevision,
        error: reasonOf(error),
        now: options.now?.(),
      });
      throw releaseError(error);
    }

    if (release.publication.status === "failed") {
      const expectedItemStatus = operation === "rollback" ? "published" : "approved";
      if (release.item.status !== expectedItemStatus) throw new ContentConflictError("Failed publication is stale");
      const restarted = await restartPublication(context.db, context.actor, {
        publicationId: release.publication.id,
        expectedItemRevision: release.item.revision,
        expectedItemStatus,
        now: options.now?.(),
      });
      itemRevision = restarted.itemRevision;
      release = { ...release, publication: restarted.publication, item: { ...release.item, status: "publishing", revision: itemRevision } };
    }
    if (release.publication.status === "pr_open" || release.publication.status === "verifying") {
      await enqueueVerification(ctx, release.publication.id, payload);
      return;
    }
    if (release.publication.status !== "publishing" || release.item.status !== "publishing") {
      throw new ContentConflictError("Publication is not in a publishable state");
    }

    let attemptId: string | undefined;
    try {
      const target = release.target;
      const contentPath = normalizeGithubContentPath(target.contentPath);
      const filePath = `${contentPath}/${loaded.item.slug}.mdx`;
      const canonicalUrl = publicationLiveUrl(target, loaded.item);
      let artifact = release.publication.releaseArtifact;
      if (!artifact) {
        // The publication row is the durable identity for this release. Replays
        // must build identical bytes before they can contend on the row lock.
        const publishedAt = release.publication.createdAt.toISOString();
        const detail = await getContentDetail(context.db, context.actor, loaded.item.id);
        const mdx = articleToMdx(loaded.article, detail.sources.map((source) => ({
          id: source.externalRef,
          url: source.url,
          title: source.title,
          excerpt: source.excerpt,
          ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
          ...(source.checkedAt ? { checkedAt: source.checkedAt.toISOString() } : {}),
          ...(source.license ? { license: source.license } : {}),
        })), { publishedAt, canonicalUrl });
        artifact = await preparePublicationArtifact(context.db, {
          publicationId: release.publication.id,
          artifact: {
            schemaVersion: 1,
            operation,
            itemId: loaded.item.id,
            versionId: loaded.version.id,
            targetId: target.id,
            contentPath,
            filePath,
            repository: target.repository,
            baseBranch: target.baseBranch,
            targetLiveUrl: target.liveUrl,
            canonicalUrl,
            contentHash: loaded.version.contentHash,
            mdxSha256: createHash("sha256").update(mdx).digest("hex"),
            publishedAt,
            mdx,
          },
        });
      }
      const now = options.now?.() ?? new Date();
      const attempt = await startPublicationAttempt(context.db, {
        publicationId: release.publication.id,
        request: {
          operation,
          itemId: loaded.item.id,
          versionId: loaded.version.id,
          targetId: target.id,
          contentPath: artifact.contentPath,
          filePath: artifact.filePath,
          contentHash: artifact.contentHash,
          mdxSha256: artifact.mdxSha256,
        },
        now,
      });
      attemptId = attempt.id;
      const input: GithubPrInput = {
        files: [{ path: artifact.filePath, content: artifact.mdx }],
        commitMessage: `content(${operation}): ${loaded.item.slug} v${loaded.version.versionNo}`,
        title: `Content (${operation}): ${loaded.article.title}`,
        body: `Publication ${release.publication.id}\nVersion ${loaded.version.id}\nVerify: ${artifact.canonicalUrl}`,
        publicationId: release.publication.id,
      };
      const open = options.openPullRequest ?? createGithubPullRequest;
      const resolveCredential = options.resolveCredential ?? withPublicationCredential;
      const credentialInput = {
        db: context.db,
        actor: context.actor,
        target,
        ...(options.resolveCredential ? {} : { keys: new Map([[ctx.env.MASTER_KEY_VERSION, loadMasterKey(ctx.env.MASTER_KEY_PATH, ctx.env.MASTER_KEY_VERSION)]]) }),
      };
      const pull = await resolveCredential(credentialInput, async (token) => {
        try {
          return await open(input, {
            token,
            repository: artifact.repository,
            baseBranch: artifact.baseBranch,
            contentPath: artifact.contentPath,
          });
        } catch (error) {
          throw redactGithubError(error, token);
        }
      });
      await markPublicationPrOpen(context.db, {
        publicationId: release.publication.id,
        branch: pull.branch,
        prNumber: pull.prNumber,
        prUrl: pull.prUrl,
        commitSha: pull.commitSha,
        attemptId,
        response: pullResponse(pull),
        now: options.now?.(),
      });
    } catch (error) {
      await markPublicationFailed(context.db, {
        publicationId: release.publication.id,
        expectedItemRevision: itemRevision,
        error: reasonOf(error),
        ...(attemptId ? { attemptId } : {}),
        now: options.now?.(),
      });
      throw releaseError(error);
    }

    // Enqueue is deliberately outside the failure block: a dropped response or
    // queue outage must leave a durable pr_open publication to retry. Live
    // verification starts only after the merge/base-content gate.
    await enqueueVerification(ctx, release.publication.id, payload);
  });
}

function pullResponse(pull: GithubPrResult): Record<string, unknown> {
  return {
    branch: pull.branch,
    prNumber: pull.prNumber,
    prUrl: pull.prUrl,
    commitSha: pull.commitSha,
    baseBranch: pull.baseBranch,
  };
}

export function createContentPublishHandler(options: ContentReleaseHandlerOptions): JobHandler {
  return {
    id: "content_publish",
    kinds: ["content_publish"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_publish");
      const payload = parsePayload(ctx.job.payload, contentPublishPayloadSchema, "content_publish");
      await performRelease(ctx, options, payload, "publish");
      return { completeness: 1 };
    },
  };
}

export function createContentRollbackHandler(options: ContentReleaseHandlerOptions): JobHandler {
  return {
    id: "content_rollback",
    kinds: ["content_rollback"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_rollback");
      const payload = parsePayload(ctx.job.payload, contentRollbackPayloadSchema, "content_rollback");
      await performRelease(ctx, options, payload, "rollback");
      return { completeness: 1 };
    },
  };
}

export function createContentVerifyHandler(options: ContentReleaseHandlerOptions): JobHandler {
  return {
    id: "content_verify",
    kinds: ["content_verify"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "content_verify");
      const payload = parsePayload(ctx.job.payload, contentVerifyPayloadSchema, "content_verify");
      await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireLineage(context, payload.contentId);
        const loaded = await loadArticle(context, payload.contentId, payload.versionId);
        const initial = await getPublicationContext(context.db, context.actor, {
          publicationId: payload.publicationId,
          itemId: payload.contentId,
          versionId: payload.versionId,
          targetId: payload.targetId,
          validateCredential: false,
        });
        if (initial.publication.status === "published") return;
        if (initial.publication.status === "failed" || initial.publication.status === "rolled_back") {
          throw new ContentConflictError("Publication verification already ended");
        }
        let attemptId: string | undefined;
        let expectedItemRevision = initial.item.revision;
        try {
          if (!initial.publication.prNumber || !initial.publication.prUrl || !initial.publication.commitSha) {
            throw new JobError("dependency_failed", "content_verify: PR is not open");
          }
          const release = await getPublicationContext(context.db, context.actor, {
            publicationId: payload.publicationId,
            itemId: payload.contentId,
            versionId: payload.versionId,
            targetId: payload.targetId,
          });
          expectedItemRevision = release.item.revision;
          if (release.item.status !== "publishing") throw new ContentConflictError("Content item is not publishing");
          const artifact = release.publication.releaseArtifact;
          if (!artifact) throw new ContentValidationError("content_verify: durable release artifact is missing");
          if (artifact.itemId !== loaded.item.id || artifact.versionId !== loaded.version.id
            || artifact.targetId !== release.target.id || artifact.operation !== release.publication.operation
            || artifact.contentHash !== loaded.version.contentHash) {
            throw new ContentValidationError("content_verify: release artifact does not match the exact version");
          }
          const now = options.now?.() ?? new Date();
          const attempt = await startPublicationAttempt(context.db, {
            publicationId: release.publication.id,
            request: {
              operation: "verify",
              itemId: loaded.item.id,
              versionId: loaded.version.id,
              targetId: release.target.id,
              publicationId: release.publication.id,
              mdxSha256: artifact.mdxSha256,
            },
            now,
          });
          attemptId = attempt.id;
          const readPullRequest = options.readPullRequest ?? getGithubPullRequestStatus;
          const resolveCredential = options.resolveCredential ?? withPublicationCredential;
          const credentialInput = {
            db: context.db,
            actor: context.actor,
            target: release.target,
            ...(options.resolveCredential ? {} : { keys: new Map([[ctx.env.MASTER_KEY_VERSION, loadMasterKey(ctx.env.MASTER_KEY_PATH, ctx.env.MASTER_KEY_VERSION)]]) }),
          };
          const status = await resolveCredential(credentialInput, async (token) => {
            try {
              return await readPullRequest({
                prNumber: release.publication.prNumber!,
                branch: release.publication.branch!,
                baseBranch: artifact.baseBranch,
                files: [{ path: artifact.filePath, content: artifact.mdx }],
              }, {
                token,
                repository: artifact.repository,
                baseBranch: artifact.baseBranch,
                contentPath: artifact.contentPath,
              });
            } catch (error) {
              throw redactGithubError(error, token);
            }
          });
          if (status.branch !== release.publication.branch || status.baseBranch !== artifact.baseBranch) {
            throw new ContentValidationError("content_verify: pull request identity changed");
          }
          if (status.headSha !== release.publication.commitSha) {
            throw new ContentValidationError("content_verify: pull request head changed");
          }
          if (status.state === "closed" && !status.merged) {
            throw new JobError("validation", "content_verify: pull request was closed without merge");
          }
          if (status.state === "open" || !status.merged || !status.baseReady || !status.baseCommitSha) {
            throw new JobError("provider_error", "content_verify: merged content is not ready on the base branch");
          }
          const publication = await markPublicationVerifying(context.db, {
            publicationId: release.publication.id,
            attemptId: attempt.id,
            now: options.now?.(),
          });
          if (publication.status === "published") return;
          if (publication.status !== "verifying") throw new ContentConflictError("Publication is not ready for verification");
          const result = await verifyLivePublication({
            url: artifact.canonicalUrl,
            article: loaded.article,
            transport: options.transport,
            resolveHost: options.resolveHost,
            internalAllowlist: options.internalAllowlist,
            signal: ctx.signal,
            timeoutMs: ctx.env.CRAWL_TIMEOUT_MS,
            maxBytes: ctx.env.CRAWL_MAX_BYTES,
            userAgent: ctx.env.CRAWL_USER_AGENT,
          });
          await markPublicationPublished(context.db, {
            publicationId: publication.id,
            expectedItemRevision: release.item.revision,
            liveUrl: result.liveUrl,
            commitSha: status.headSha,
            attemptId: attempt.id,
            response: {
              liveUrl: result.liveUrl,
              canonical: result.canonical,
              title: result.title,
              description: result.description,
              h1: result.h1,
              wordCount: result.wordCount,
              pageWordCount: result.pageWordCount,
              expectedContentDigest: result.expectedContentDigest,
              renderedContentDigest: result.renderedContentDigest,
              prHeadSha: status.headSha,
              baseCommitSha: status.baseCommitSha,
              verifiedAt: (options.now?.() ?? new Date()).toISOString(),
            },
            now: options.now?.(),
          });
        } catch (error) {
          const aborted = ctx.signal.aborted || error instanceof CrawlAbortedError;
          const retryable = retryableReleaseError(error, aborted);
          if (!retryable) {
            try {
              await markPublicationFailed(context.db, {
                publicationId: initial.publication.id,
                expectedItemRevision,
                error: reasonOf(error),
                ...(attemptId ? { attemptId } : {}),
                now: options.now?.(),
              });
            } catch (failureError) {
              if (attemptId) {
                await finishPublicationAttempt(context.db, {
                  attemptId,
                  publicationId: initial.publication.id,
                  status: "failed",
                  error: reasonOf(error),
                  now: options.now?.(),
                });
              }
              throw releaseError(failureError);
            }
          } else if (attemptId) {
            await finishPublicationAttempt(context.db, {
              attemptId,
              publicationId: initial.publication.id,
              status: "failed",
              error: reasonOf(error),
              now: options.now?.(),
            });
          }
          if (aborted) {
            throw new JobError("cancelled", "content_verify aborted", { cause: new Error(reasonOf(error)) });
          }
          throw releaseError(error);
        }
      });
      return { completeness: 1 };
    },
  };
}

export function createContentReleaseHandlers(options: ContentReleaseHandlerOptions): JobHandler[] {
  return [
    createContentPublishHandler(options),
    createContentVerifyHandler(options),
    createContentRollbackHandler(options),
  ];
}
