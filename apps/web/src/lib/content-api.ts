import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import {
  ContentConflictError,
  ContentValidationError,
  ForbiddenError,
  NotFoundError,
  assertProjectAccess,
  clusters,
  contentHash,
  contentReviews,
  getContentItem,
  getContentVersion,
  keywordSets,
  publications,
  ScheduleConflictError,
  ScheduleValidationError,
  users,
  type Actor,
  type Database,
} from "@seo/db";
import { getDb, withWorkspace } from "./db";
import { getCurrentUser, type SessionUser } from "./session";

export const uuidSchema = z.string().uuid();

const httpUrlSchema = z.url().max(2048).refine((value) => {
  const url = new URL(value);
  return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
}, { message: "Нужен HTTP(S)-URL без логина и пароля" });

const sourceSchema = z.object({
  id: z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),
  url: httpUrlSchema,
  title: z.string().trim().min(1).max(500),
  excerpt: z.string().trim().min(1).max(20_000),
  publishedAt: z.iso.date().optional(),
  checkedAt: z.iso.datetime({ offset: true }).optional(),
  license: z.string().trim().max(200).optional(),
}).strict();

/** Mirrors packages/content contentProduceInputSchema, without client-controlled tenancy. */
export const contentProduceBodySchema = z.object({
  action: z.enum(["plan", "produce", "refresh"]).default("produce"),
  contentId: uuidSchema.optional(),
  refreshFromVersionId: uuidSchema.optional(),
  refreshReason: z.string().trim().max(2_000).optional(),
  brand: z.string().trim().min(1).max(200),
  topic: z.string().trim().min(3).max(300),
  region: z.string().trim().min(1).max(32).default("213"),
  slug: z.string().trim().min(1).max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  primaryUrl: httpUrlSchema.optional(),
  language: z.string().min(2).max(16).default("ru"),
  articleType: z.enum(["informational", "commercial"]).default("informational"),
  wordCount: z.int().min(1_200).max(6_000).default(3_000),
  tone: z.string().trim().max(200).optional(),
  semanticCore: z.array(z.string().trim().min(1).max(300)).max(200).default([]),
  sources: z.array(sourceSchema).max(50).default([]),
  ownerId: uuidSchema.optional(),
  authorName: z.string().trim().min(1).max(200).optional(),
  authorRole: z.string().trim().min(1).max(200).optional(),
  authorProfileUrl: httpUrlSchema.optional(),
  lastmod: z.iso.date().optional(),
  keywordSetId: uuidSchema.optional(),
  clusterId: uuidSchema.optional(),
  device: z.enum(["desktop", "mobile", "tablet"]).default("desktop"),
  engine: z.enum(["yandex", "google"]).default("yandex"),
  method: z.enum(["auto", "cloud", "browser"]).default("auto"),
}).strict().refine((value) => !value.refreshFromVersionId || (value.contentId && value.refreshReason), {
  message: "Для обновления нужны contentId, refreshFromVersionId и refreshReason",
  path: ["refreshReason"],
}).refine((value) => value.action !== "refresh" || (value.contentId && value.refreshFromVersionId && value.refreshReason), {
  message: "Для действия refresh нужны contentId, refreshFromVersionId и refreshReason",
  path: ["refreshFromVersionId"],
});

export const contentReviewBodySchema = z.object({
  versionId: uuidSchema,
  decision: z.enum(["approve", "reject", "request_changes"]),
  comment: z.string().trim().max(4_000).optional(),
}).strict();

export const contentReleaseBodySchema = z.object({
  versionId: uuidSchema,
  targetId: uuidSchema,
  operation: z.enum(["publish", "rollback"]).default("publish"),
}).strict();

const repositorySchema = z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, {
  message: "Репозиторий должен иметь формат owner/repository",
}).refine((value) => value.split("/").every((part) => part !== "." && part !== ".."), {
  message: "Некорректное имя репозитория",
});

const baseBranchSchema = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._/-]+$/, {
  message: "Ветка содержит недопустимые символы",
}).refine((value) =>
  !value.startsWith("-")
  && !value.startsWith("/")
  && !value.endsWith("/")
  && !value.endsWith(".")
  && !value.includes("//")
  && !value.includes("..")
  && !value.includes("@{")
  && !value.endsWith(".lock")
  && value !== "@", {
  message: "Некорректное имя базовой ветки",
});

const contentPathSchema = z.string().trim().min(1).max(500).refine((value) => {
  if (value.includes("\\")) return false;
  const parts = value.split("/");
  return !value.startsWith("/") && parts.every((part) => part !== "" && part !== "." && part !== "..");
}, { message: "Путь должен быть относительным, без пустых сегментов, . и .." });

export const publicationTargetBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  adapter: z.literal("github_pr"),
  repository: repositorySchema,
  baseBranch: baseBranchSchema.default("main"),
  contentPath: contentPathSchema.default("content/articles"),
  liveUrl: httpUrlSchema,
  credentialId: uuidSchema,
  enabled: z.boolean().default(true),
}).strict();

export const publicationTargetPatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  repository: repositorySchema.optional(),
  baseBranch: baseBranchSchema.optional(),
  contentPath: contentPathSchema.optional(),
  liveUrl: httpUrlSchema.optional(),
  credentialId: uuidSchema.optional(),
  enabled: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: "Нужно передать хотя бы одно поле" });

export function contentActor(user: SessionUser): Actor {
  return { userId: user.id, workspaceId: user.workspaceId, role: user.role };
}

export async function requireContentProject(projectId: string) {
  const user = await getCurrentUser();
  if (!user) return null;
  const actor = contentActor(user);
  const project = await withWorkspace(user.workspaceId, () => assertProjectAccess(getDb(), actor, projectId));
  return { user, actor, project };
}

export async function requireContentItem(projectId: string, itemId: string) {
  if (!uuidSchema.safeParse(itemId).success) throw new NotFoundError("Content item not found");
  const scope = await requireContentProject(projectId);
  if (!scope) return null;
  const item = await withWorkspace(scope.user.workspaceId, () => getContentItem(getDb(), scope.actor, itemId));
  if (item.projectId !== projectId) throw new NotFoundError("Content item not found");
  return { ...scope, item };
}

export async function requireContentVersion(projectId: string, itemId: string, versionId: string) {
  const scope = await requireContentItem(projectId, itemId);
  if (!scope) return null;
  const version = await withWorkspace(scope.user.workspaceId, () => getContentVersion(getDb(), itemId, versionId));
  return { ...scope, version };
}

export function assertPrimaryUrlDomain(primaryUrl: string | undefined, projectDomain: string) {
  if (!primaryUrl) return;
  const hostname = new URL(primaryUrl).hostname.toLocaleLowerCase();
  const domain = projectDomain.toLocaleLowerCase().replace(/^www\./u, "");
  if (hostname !== domain && !hostname.endsWith(`.${domain}`)) {
    throw new ContentValidationError(`primaryUrl должен принадлежать домену ${projectDomain}`);
  }
}

export async function assertContentReferences(
  db: Database,
  actor: Actor,
  input: { ownerId?: string; keywordSetId?: string; clusterId?: string; projectId: string },
) {
  if (input.ownerId && input.ownerId !== actor.userId) {
    const [owner] = await db.select({ id: users.id }).from(users).where(and(
      eq(users.id, input.ownerId),
      eq(users.workspaceId, actor.workspaceId),
    )).limit(1);
    if (!owner) throw new NotFoundError("Owner not found");
  }
  if (input.keywordSetId) {
    const [keywordSet] = await db.select({ id: keywordSets.id }).from(keywordSets).where(and(
      eq(keywordSets.id, input.keywordSetId),
      eq(keywordSets.projectId, input.projectId),
    )).limit(1);
    if (!keywordSet) throw new NotFoundError("Keyword set not found");
  }
  if (input.clusterId) {
    const [cluster] = await db.select({ id: clusters.id }).from(clusters).where(and(
      eq(clusters.id, input.clusterId),
      eq(clusters.projectId, input.projectId),
    )).limit(1);
    if (!cluster) throw new NotFoundError("Cluster not found");
  }
}

export function contentJson(data: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(data, { ...init, headers });
}

export function noStoreResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function contentRunRequest(request: Request, path: string, body: unknown) {
  const headers = new Headers({ "Content-Type": "application/json" });
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  return new Request(new URL(path, request.url), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

export function assertReleaseVersion(
  version: Awaited<ReturnType<typeof getContentVersion>>,
  item: Awaited<ReturnType<typeof getContentItem>>,
) {
  if (version.stage !== "fact_checked") {
    throw new ContentValidationError("Релиз доступен только для fact_checked-версии");
  }
  if (version.schemaVersion !== "content-article.v1" || version.contentHash !== contentHash(version.content)) {
    throw new ContentValidationError("Схема или hash версии не совпадает с сохранённым снимком");
  }
  const content = version.content;
  if (!content || typeof content !== "object" || Array.isArray(content) || (content as { slug?: unknown }).slug !== item.slug) {
    throw new ContentValidationError("Сохранённая версия не соответствует slug статьи");
  }
}

/** Fail fast before queueing; the worker repeats these checks transactionally. */
export async function assertReleaseRecords(
  db: Database,
  actor: Actor,
  input: { itemId: string; versionId: string; targetId: string; operation: "publish" | "rollback" },
) {
  if (input.operation === "publish") {
    const [approval] = await db.select({ id: contentReviews.id }).from(contentReviews).where(and(
      eq(contentReviews.workspaceId, actor.workspaceId),
      eq(contentReviews.itemId, input.itemId),
      eq(contentReviews.versionId, input.versionId),
      eq(contentReviews.decision, "approve"),
    )).limit(1);
    if (!approval) throw new ContentConflictError("У точной версии нет записи об утверждении");
    return;
  }
  const [verified] = await db.select({ id: publications.id }).from(publications).where(and(
    eq(publications.workspaceId, actor.workspaceId),
    eq(publications.itemId, input.itemId),
    eq(publications.versionId, input.versionId),
    eq(publications.targetId, input.targetId),
    inArray(publications.status, ["published", "rolled_back"]),
    isNotNull(publications.liveVerifiedAt),
  )).limit(1);
  if (!verified) throw new ContentConflictError("Версия ранее не была проверена на выбранной цели публикации");
}

export function contentError(error: unknown) {
  if (error instanceof NotFoundError) return contentJson({ error: "not_found" }, { status: 404 });
  if (error instanceof ForbiddenError) return contentJson({ error: "forbidden" }, { status: 403 });
  if (error instanceof ContentConflictError) return contentJson({ error: error.message }, { status: 409 });
  if (error instanceof ContentValidationError) return contentJson({ error: error.message }, { status: 400 });
  if (error instanceof ScheduleValidationError) return contentJson({ error: error.message }, { status: 400 });
  if (error instanceof ScheduleConflictError) return contentJson({ error: error.message }, { status: 409 });
  if ((error as { code?: string }).code === "23505") return contentJson({ error: "Запись уже существует" }, { status: 409 });
  return null;
}

export function invalidBody(error: z.ZodError) {
  return contentJson({
    error: "invalid",
    issues: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`),
  }, { status: 400 });
}
