import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { decryptSecret, type MasterKey } from "@seo/shared";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import {
  contentItems,
  contentRefreshEvents,
  contentReviews,
  credentials,
  publicationAttempts,
  publications,
  publicationTargets,
} from "../schema/index";
import type { contentVersions, PublicationReleaseArtifact } from "../schema/index";
import { assertProjectAccess, NotFoundError, type Actor } from "./access";
import { ContentConflictError, ContentValidationError, getContentVersion } from "./content";
import { enqueueNotificationOutbox } from "./outbox";
import { writeAuditLog } from "./audit";

type PublicationRow = typeof publications.$inferSelect;
type PublicationTargetRow = typeof publicationTargets.$inferSelect;
type ContentItemRow = typeof contentItems.$inferSelect;
type ContentVersionRow = typeof contentVersions.$inferSelect;

export interface PublicationCredentialIdentity {
  id: string;
  workspaceId: string;
  projectId: string | null;
  scope: string;
  provider: string;
  kind: string;
  status: string;
}

export interface PublicationCredentialInput {
  db: Database;
  actor: Actor;
  target: PublicationTargetRow;
  /** Supplied by the worker only for the default decrypting resolver. */
  keys?: ReadonlyMap<number, MasterKey>;
}

/** The token is passed only to the short-lived adapter callback, never returned. */
export type PublicationCredentialResolver = <T>(
  input: PublicationCredentialInput,
  useToken: (token: string) => Promise<T>,
) => Promise<T>;

function workspace(): string {
  const value = currentWorkspaceId();
  if (!value) throw new Error("Publication operation requires workspace scope");
  return value;
}

function assertWorkspaceActor(actor: Actor): void {
  if (workspace() !== actor.workspaceId) throw new ContentValidationError("Workspace mismatch");
}

function redactPublicationError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(token|access_token|api[_-]?key|secret|password)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1=[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]+\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted]");
}

function redactKnownToken(message: string, token: string): string {
  if (!token) return message;
  return message.split(token).join("[redacted]").split(encodeURIComponent(token)).join("[redacted]");
}

export function redactCredentialCallbackError(error: unknown, token: string): unknown {
  const message = redactKnownToken(redactPublicationError(error), token);
  if (!(error instanceof Error)) return new Error(message);
  const descriptors: PropertyDescriptorMap = {
    message: { value: message, writable: true, enumerable: false, configurable: true },
  };
  // Provider errors are untrusted payloads. Never carry their stack, cause or
  // arbitrary response fields across the credential boundary, even when the
  // known token was redacted from the message.
  if (typeof error.name === "string") {
    descriptors.name = { value: redactKnownToken(error.name, token), writable: true, enumerable: false, configurable: true };
  }
  const metadata = error as Error & { status?: unknown; code?: unknown; retryable?: unknown };
  if (typeof metadata.status === "number" && Number.isFinite(metadata.status)) {
    descriptors.status = { value: metadata.status, writable: true, enumerable: true, configurable: true };
  }
  if (typeof metadata.code === "string") {
    descriptors.code = { value: redactKnownToken(metadata.code, token), writable: true, enumerable: true, configurable: true };
  } else if (typeof metadata.code === "number" && Number.isFinite(metadata.code)) {
    descriptors.code = { value: metadata.code, writable: true, enumerable: true, configurable: true };
  }
  if (typeof metadata.retryable === "boolean") {
    descriptors.retryable = { value: metadata.retryable, writable: true, enumerable: true, configurable: true };
  }
  return Object.create(Object.getPrototypeOf(error), descriptors) as Error;
}

function assertContentPath(path: string): void {
  const normalized = path.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new ContentValidationError("Unsafe publication contentPath");
  }
}

/** Fail closed before a target can mutate content state or decrypt a secret. */
export function assertPublicationCredentialAccess(input: {
  actor: Actor;
  target: Pick<PublicationTargetRow, "id" | "workspaceId" | "projectId" | "credentialId" | "adapter" | "enabled">;
  credential: PublicationCredentialIdentity;
}): void {
  const { actor, target, credential } = input;
  if (target.workspaceId !== actor.workspaceId || credential.workspaceId !== actor.workspaceId) {
    throw new ContentValidationError("Publication credential belongs to another workspace");
  }
  if (target.credentialId !== credential.id) throw new ContentValidationError("Publication credential mismatch");
  if (!target.enabled || target.adapter !== "github_pr") throw new ContentValidationError("Publication target is not enabled for GitHub PR");
  if (credential.provider !== "github" || credential.kind !== "static") {
    throw new ContentValidationError("Publication requires a static GitHub credential");
  }
  if (credential.status !== "valid") {
    throw new ContentValidationError("Publication credential is not usable");
  }
  if (credential.scope === "workspace") {
    if (credential.projectId !== null) throw new ContentValidationError("Workspace credential must not be project-scoped");
    return;
  }
  if (credential.scope === "project" && credential.projectId === target.projectId) return;
  throw new ContentValidationError("Publication credential belongs to another project");
}

async function credentialForTarget(
  db: Database,
  actor: Actor,
  target: PublicationTargetRow,
): Promise<PublicationCredentialIdentity> {
  assertWorkspaceActor(actor);
  await assertProjectAccess(db, actor, target.projectId);
  const [credential] = await db.select({
    id: credentials.id,
    workspaceId: credentials.workspaceId,
    projectId: credentials.projectId,
    scope: credentials.scope,
    provider: credentials.provider,
    kind: credentials.kind,
    status: credentials.status,
  }).from(credentials).where(and(
    eq(credentials.id, target.credentialId),
    eq(credentials.workspaceId, actor.workspaceId),
  )).limit(1);
  if (!credential) throw new ContentValidationError("Publication credential not found");
  assertPublicationCredentialAccess({ actor, target, credential });
  return credential;
}

export async function withPublicationCredential<T>(
  input: PublicationCredentialInput,
  useToken: (token: string) => Promise<T>,
): Promise<T> {
  const token = await dbTransaction(input.db, async (tx) => {
    await assertProjectAccess(tx, input.actor, input.target.projectId);
    const [target] = await tx.select().from(publicationTargets).where(and(
      eq(publicationTargets.id, input.target.id),
      eq(publicationTargets.workspaceId, input.actor.workspaceId),
      eq(publicationTargets.projectId, input.target.projectId),
    )).limit(1).for("update");
    if (!target || target.credentialId !== input.target.credentialId) {
      throw new ContentValidationError("Publication target credential changed");
    }
    const [credential] = await tx.select({
      id: credentials.id,
      workspaceId: credentials.workspaceId,
      projectId: credentials.projectId,
      scope: credentials.scope,
      provider: credentials.provider,
      kind: credentials.kind,
      status: credentials.status,
      ciphertext: credentials.ciphertext,
      iv: credentials.iv,
      tag: credentials.tag,
      keyVersion: credentials.keyVersion,
    }).from(credentials).where(and(
      eq(credentials.id, target.credentialId),
      eq(credentials.workspaceId, input.actor.workspaceId),
    )).limit(1).for("update");
    if (!credential) throw new ContentValidationError("Publication credential not found");
    assertPublicationCredentialAccess({ actor: input.actor, target, credential });
    if (!input.keys) throw new ContentValidationError("Publication master keys are not configured");
    const decrypted = decryptSecret(credential, input.keys);
    if (!decrypted.trim()) throw new ContentValidationError("Publication credential is empty");
    return decrypted;
  });
  try {
    return await useToken(token);
  } catch (error) {
    throw redactCredentialCallbackError(error, token);
  }
}

async function dbTransaction<T>(db: Database, operation: (tx: Database) => Promise<T>): Promise<T> {
  return db.transaction(async (transaction) => operation(transaction as unknown as Database));
}

async function lockItem(tx: Database, itemId: string): Promise<ContentItemRow> {
  const [item] = await tx.select().from(contentItems)
    .where(and(eq(contentItems.id, itemId), eq(contentItems.workspaceId, workspace())))
    .limit(1).for("update");
  if (!item) throw new NotFoundError("Content item not found");
  return item;
}

async function targetForItem(
  db: Database,
  actor: Actor,
  item: ContentItemRow,
  targetId: string,
  requireEnabled: boolean,
): Promise<PublicationTargetRow> {
  const [target] = await db.select().from(publicationTargets).where(and(
    eq(publicationTargets.id, targetId),
    eq(publicationTargets.workspaceId, actor.workspaceId),
    eq(publicationTargets.projectId, item.projectId),
  )).limit(1);
  if (!target || (requireEnabled && !target.enabled)) throw new NotFoundError("Publication target not found or disabled");
  if (target.adapter !== "github_pr") throw new ContentValidationError("Only GitHub PR publication targets are supported");
  assertContentPath(target.contentPath);
  return target;
}

export interface CreatePublicationInput {
  itemId: string;
  versionId: string;
  targetId: string;
  operation: "publish" | "rollback";
  idempotencyKey: string;
}

function matchesPublication(publication: PublicationRow, input: CreatePublicationInput): boolean {
  return publication.itemId === input.itemId
    && publication.targetId === input.targetId
    && publication.versionId === input.versionId
    && publication.operation === input.operation;
}

async function assertPublicationLineage(
  db: Database,
  actor: Actor,
  item: ContentItemRow,
  target: PublicationTargetRow,
  version: ContentVersionRow,
  operation: "publish" | "rollback",
): Promise<void> {
  if (version.itemId !== item.id || version.workspaceId !== actor.workspaceId || version.stage !== "fact_checked") {
    throw new ContentConflictError("Publication requires an exact fact-checked item version");
  }
  if (operation === "publish") {
    if (item.status !== "approved" || item.draftVersionId !== version.id) {
      throw new ContentConflictError("Only the current approved fact-checked version can be published");
    }
    const [approval] = await db.select({ id: contentReviews.id }).from(contentReviews).where(and(
      eq(contentReviews.workspaceId, actor.workspaceId),
      eq(contentReviews.itemId, item.id),
      eq(contentReviews.versionId, version.id),
      eq(contentReviews.decision, "approve"),
    )).limit(1);
    if (!approval) throw new ContentConflictError("Exact content version has no approval record");
    return;
  }
  if (item.status !== "published" || !item.liveVersionId || item.liveVersionId === version.id) {
    throw new ContentConflictError("Rollback requires a published item and a different fact-checked version");
  }
  const [previous] = await db.select({ id: publications.id }).from(publications).where(and(
    eq(publications.workspaceId, actor.workspaceId),
    eq(publications.itemId, item.id),
    eq(publications.targetId, target.id),
    eq(publications.versionId, version.id),
    inArray(publications.status, ["published", "rolled_back"]),
    sql`${publications.liveVerifiedAt} IS NOT NULL`,
  )).limit(1);
  if (!previous) throw new ContentConflictError("Rollback version was not previously verified on this target");
}

export async function createPublication(
  db: Database,
  actor: Actor,
  input: CreatePublicationInput,
): Promise<{ publication: PublicationRow; itemRevision: number }> {
  assertWorkspaceActor(actor);
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 128) {
    throw new ContentValidationError("Invalid publication idempotency key");
  }
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // The item lock serializes state transitions; the database unique indexes
    // remain the final idempotency boundary for concurrent/external writers.
    const item = await lockItem(tx, input.itemId);
    await assertProjectAccess(tx, actor, item.projectId);

    const [byKey] = await tx.select().from(publications).where(and(
      eq(publications.idempotencyKey, input.idempotencyKey),
      eq(publications.workspaceId, actor.workspaceId),
    )).limit(1);
    if (byKey) {
      if (!matchesPublication(byKey, input)) throw new ContentConflictError("Idempotency key was already used for another publication");
      return { publication: byKey, itemRevision: item.revision };
    }

    const target = await targetForItem(tx, actor, item, input.targetId, true);
    const version = await getContentVersion(tx, item.id, input.versionId);
    const [sameOperation] = await tx.select().from(publications).where(and(
      eq(publications.workspaceId, actor.workspaceId),
      eq(publications.itemId, item.id),
      eq(publications.targetId, target.id),
      eq(publications.versionId, version.id),
      eq(publications.operation, input.operation),
    )).orderBy(publications.createdAt, publications.id).limit(1);
    if (sameOperation) return { publication: sameOperation, itemRevision: item.revision };

    await assertPublicationLineage(tx, actor, item, target, version, input.operation);
    await credentialForTarget(tx, actor, target);
    const inserted = await tx.insert(publications).values({
      workspaceId: actor.workspaceId,
      itemId: item.id,
      targetId: target.id,
      versionId: version.id,
      operation: input.operation,
      status: "publishing",
      idempotencyKey: input.idempotencyKey,
      requestedBy: actor.userId,
    }).onConflictDoNothing().returning();
    const publication = inserted[0];
    if (!publication) {
      const [existing] = await tx.select().from(publications).where(and(
        eq(publications.workspaceId, actor.workspaceId),
        eq(publications.itemId, item.id),
        eq(publications.targetId, target.id),
        eq(publications.versionId, version.id),
        eq(publications.operation, input.operation),
      )).limit(1);
      if (existing) return { publication: existing, itemRevision: item.revision };
      const [byKey] = await tx.select().from(publications).where(and(
        eq(publications.workspaceId, actor.workspaceId),
        eq(publications.idempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (!byKey || !matchesPublication(byKey, input)) {
        throw new ContentConflictError("Idempotency key was already used for another publication");
      }
      return { publication: byKey, itemRevision: item.revision };
    }

    const updated = await tx.update(contentItems).set({
      status: "publishing",
      revision: sql`${contentItems.revision} + 1`,
      updatedAt: new Date(),
    }).where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision))).returning();
    if (!updated[0]) throw new ContentConflictError();
    await writeAuditLog(tx, {
      userId: actor.userId,
      action: `content.publication.${input.operation}`,
      target: `publication:${publication.id}`,
      meta: { itemId: item.id, versionId: version.id, targetId: target.id },
    });
    return { publication, itemRevision: item.revision + 1 };
  });
}

export interface PublicationContext {
  publication: PublicationRow;
  item: ContentItemRow;
  target: PublicationTargetRow;
  version: ContentVersionRow;
}

export async function getPublicationContext(
  db: Database,
  actor: Actor,
  input: { publicationId: string; itemId?: string; versionId?: string; targetId?: string; operation?: "publish" | "rollback"; validateCredential?: boolean },
): Promise<PublicationContext> {
  const publication = await getPublication(db, { publicationId: input.publicationId, itemId: input.itemId });
  const item = await getContentItemForPublication(db, actor, publication.itemId);
  if (input.versionId && publication.versionId !== input.versionId) throw new ContentValidationError("Publication version mismatch");
  if (input.targetId && publication.targetId !== input.targetId) throw new ContentValidationError("Publication target mismatch");
  if (input.operation && publication.operation !== input.operation) throw new ContentValidationError("Publication operation mismatch");
  const target = await targetForItem(db, actor, item, publication.targetId, false);
  const version = await getContentVersion(db, item.id, publication.versionId);
  if (input.validateCredential !== false) await credentialForTarget(db, actor, target);
  return { publication, item, target, version };
}

function assertReleaseArtifact(publication: PublicationRow, artifact: PublicationReleaseArtifact): void {
  if (artifact.schemaVersion !== 1 || artifact.operation !== publication.operation
    || artifact.itemId !== publication.itemId || artifact.versionId !== publication.versionId
    || artifact.targetId !== publication.targetId) {
    throw new ContentValidationError("Publication release artifact identity mismatch");
  }
  if (!artifact.mdx || createHash("sha256").update(artifact.mdx).digest("hex") !== artifact.mdxSha256) {
    throw new ContentValidationError("Publication release artifact MDX hash mismatch");
  }
  if (!/^[a-f0-9]{64}$/.test(artifact.contentHash) || !Number.isFinite(Date.parse(artifact.publishedAt))) {
    throw new ContentValidationError("Publication release artifact metadata is invalid");
  }
  assertContentPath(artifact.contentPath);
  assertContentPath(artifact.filePath);
  if (!artifact.filePath.startsWith(`${artifact.contentPath}/`)) {
    throw new ContentValidationError("Publication release artifact filePath is outside contentPath");
  }
  for (const value of [artifact.targetLiveUrl, artifact.canonicalUrl]) {
    try {
      const url = new URL(value);
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) throw new Error();
    } catch {
      throw new ContentValidationError("Publication release artifact URL is invalid");
    }
  }
}

/** Persist the exact MDX once; retries reuse the committed bytes and timestamp. */
export async function preparePublicationArtifact(
  db: Database,
  input: { publicationId: string; artifact: PublicationReleaseArtifact },
): Promise<PublicationReleaseArtifact> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    assertReleaseArtifact(publication, input.artifact);
    if (publication.releaseArtifact) {
      if (!isDeepStrictEqual(publication.releaseArtifact, input.artifact)) {
        throw new ContentConflictError("Publication release artifact is immutable");
      }
      return publication.releaseArtifact;
    }
    if (publication.status !== "publishing") throw new ContentConflictError("Publication is not preparing a release");
    const [updated] = await tx.update(publications).set({ releaseArtifact: input.artifact, updatedAt: new Date() })
      .where(eq(publications.id, publication.id)).returning();
    if (!updated?.releaseArtifact) throw new ContentConflictError("Publication release artifact was not stored");
    return updated.releaseArtifact;
  });
}

async function getContentItemForPublication(db: Database, actor: Actor, itemId: string): Promise<ContentItemRow> {
  assertWorkspaceActor(actor);
  const [item] = await db.select().from(contentItems).where(and(
    eq(contentItems.id, itemId),
    eq(contentItems.workspaceId, actor.workspaceId),
  )).limit(1);
  if (!item) throw new NotFoundError("Content item not found");
  await assertProjectAccess(db, actor, item.projectId);
  return item;
}

export async function getPublication(
  db: Database,
  input: { publicationId: string; itemId?: string },
): Promise<PublicationRow> {
  const conditions = [eq(publications.id, input.publicationId), eq(publications.workspaceId, workspace())];
  if (input.itemId) conditions.push(eq(publications.itemId, input.itemId));
  const [publication] = await db.select().from(publications).where(and(...conditions)).limit(1);
  if (!publication) throw new NotFoundError("Publication not found");
  return publication;
}

export async function listPublications(
  db: Database,
  input: { itemId: string; limit?: number },
): Promise<PublicationRow[]> {
  return db.select().from(publications).where(and(
    eq(publications.itemId, input.itemId),
    eq(publications.workspaceId, workspace()),
  )).orderBy(desc(publications.createdAt)).limit(Math.min(input.limit ?? 50, 200));
}

/** Ответ последней успешной попытки публикации — базовый снимок live-страницы для drift-check. */
export async function getLatestPublicationAttemptResponse(
  db: Database,
  publicationId: string,
): Promise<Record<string, unknown> | null> {
  const [attempt] = await db
    .select({ response: publicationAttempts.response })
    .from(publicationAttempts)
    .where(and(
      eq(publicationAttempts.publicationId, publicationId),
      eq(publicationAttempts.workspaceId, workspace()),
      eq(publicationAttempts.status, "succeeded"),
    ))
    .orderBy(desc(publicationAttempts.attemptNo))
    .limit(1);
  return attempt?.response ?? null;
}

export async function restartPublication(
  db: Database,
  actor: Actor,
  input: { publicationId: string; expectedItemRevision: number; expectedItemStatus: "approved" | "published"; now?: Date },
): Promise<{ publication: PublicationRow; itemRevision: number }> {
  assertWorkspaceActor(actor);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (publication.status !== "failed") throw new ContentConflictError("Only a failed publication can be restarted");
    const item = await lockItem(tx, publication.itemId);
    if (item.revision !== input.expectedItemRevision || item.status !== input.expectedItemStatus) throw new ContentConflictError();
    const [active] = await tx.select({ id: publications.id }).from(publications).where(and(
      eq(publications.itemId, item.id),
      eq(publications.workspaceId, workspace()),
      nePublicationId(publication.id),
      inArray(publications.status, ["publishing", "pr_open", "verifying"]),
    )).limit(1);
    if (active) throw new ContentConflictError("Another publication is already active");
    const target = await targetForItem(tx, actor, item, publication.targetId, true);
    const version = await getContentVersion(tx, item.id, publication.versionId);
    await assertPublicationLineage(tx, actor, item, target, version, publication.operation as "publish" | "rollback");
    await credentialForTarget(tx, actor, target);
    const now = input.now ?? new Date();
    const [updatedPublication] = await tx.update(publications).set({
      status: "publishing",
      error: null,
      updatedAt: now,
    }).where(eq(publications.id, publication.id)).returning();
    if (!updatedPublication) throw new ContentConflictError();
    const [updatedItem] = await tx.update(contentItems).set({
      status: "publishing",
      revision: sql`${contentItems.revision} + 1`,
      updatedAt: now,
    }).where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision))).returning();
    if (!updatedItem) throw new ContentConflictError();
    return { publication: updatedPublication, itemRevision: item.revision + 1 };
  });
}

function nePublicationId(id: string) {
  return sql`${publications.id} <> ${id}::uuid`;
}

export async function startPublicationAttempt(
  db: Database,
  input: { publicationId: string; request: Record<string, unknown>; now?: Date },
): Promise<typeof publicationAttempts.$inferSelect> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (!["publishing", "pr_open", "verifying"].includes(publication.status)) {
      throw new ContentConflictError("Publication is not active");
    }
    const now = input.now ?? new Date();
    // A retry supersedes work abandoned by a crashed/lost handler. The row lock
    // makes this explicit, so no started attempt is silently left behind.
    await tx.update(publicationAttempts).set({
      status: "failed",
      error: "Publication attempt superseded by retry",
      finishedAt: now,
    }).where(and(
      eq(publicationAttempts.publicationId, publication.id),
      eq(publicationAttempts.workspaceId, publication.workspaceId),
      eq(publicationAttempts.status, "started"),
    ));
    const [max] = await tx.select({ value: sql<number>`coalesce(max(${publicationAttempts.attemptNo}), 0)::int` })
      .from(publicationAttempts).where(eq(publicationAttempts.publicationId, publication.id));
    const rows = await tx.insert(publicationAttempts).values({
      workspaceId: publication.workspaceId,
      publicationId: publication.id,
      attemptNo: (max?.value ?? 0) + 1,
      status: "started",
      request: input.request,
      startedAt: now,
    }).returning();
    const attempt = rows[0];
    if (!attempt) throw new Error("Publication attempt insert returned no row");
    return attempt;
  });
}

export async function finishPublicationAttempt(
  db: Database,
  input: { attemptId: string; publicationId?: string; status: "succeeded" | "failed"; response?: Record<string, unknown>; error?: string; now?: Date },
): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    let publicationId = input.publicationId;
    if (!publicationId) {
      const [attempt] = await tx.select({ publicationId: publicationAttempts.publicationId }).from(publicationAttempts).where(and(
        eq(publicationAttempts.id, input.attemptId),
        eq(publicationAttempts.workspaceId, workspace()),
      )).limit(1);
      if (!attempt) throw new NotFoundError("Publication attempt not found");
      publicationId = attempt.publicationId;
    }
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    await finishAttemptInTransaction(tx, publication, input.attemptId, input.status, input.response, input.error, input.now ?? new Date());
  });
}

export async function markPublicationPrOpen(
  db: Database,
  input: {
    publicationId: string;
    branch: string;
    prNumber: number;
    prUrl: string;
    commitSha: string | null;
    attemptId: string;
    response?: Record<string, unknown>;
    now?: Date;
  },
): Promise<PublicationRow> {
  if (!input.attemptId) throw new ContentConflictError("Publication PR opening requires an attempt");
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (publication.status === "pr_open" || publication.status === "verifying") {
      if (publication.branch !== input.branch || publication.prNumber !== input.prNumber || publication.prUrl !== input.prUrl || publication.commitSha !== input.commitSha) {
        throw new ContentConflictError("Publication PR changed");
      }
      const attemptStatus = await finishAttemptInTransaction(tx, publication, input.attemptId, "succeeded", input.response, undefined, input.now ?? new Date());
      if (attemptStatus === "failed") throw new ContentConflictError("Publication attempt already failed");
      return publication;
    }
    if (publication.status !== "publishing") throw new ContentConflictError("Publication is not publishing");
    const now = input.now ?? new Date();
    await assertCurrentPublicationAttempt(tx, publication, input.attemptId, true);
    const attemptStatus = await finishAttemptInTransaction(tx, publication, input.attemptId, "succeeded", input.response, undefined, now);
    if (attemptStatus === "failed") throw new ContentConflictError("Publication attempt already failed");
    const updated = await tx.update(publications).set({
      status: "pr_open",
      branch: input.branch,
      prNumber: input.prNumber,
      prUrl: input.prUrl,
      commitSha: input.commitSha,
      error: null,
      updatedAt: now,
    }).where(eq(publications.id, publication.id)).returning();
    const row = updated[0];
    if (!row) throw new ContentConflictError();
    return row;
  });
}

export async function markPublicationVerifying(
  db: Database,
  input: { publicationId: string; attemptId: string; now?: Date },
): Promise<PublicationRow> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (publication.status === "published" || publication.status === "rolled_back") return publication;
    if (!["pr_open", "verifying"].includes(publication.status)) {
      throw new ContentConflictError("Publication is not ready for live verification");
    }
    await assertCurrentPublicationAttempt(tx, publication, input.attemptId, true);
    const updated = await tx.update(publications).set({ status: "verifying", updatedAt: input.now ?? new Date(), error: null })
      .where(eq(publications.id, publication.id)).returning();
    const row = updated[0];
    if (!row) throw new ContentConflictError();
    return row;
  });
}

async function assertCurrentPublicationAttempt(
  tx: Database,
  publication: PublicationRow,
  attemptId: string,
  requireStarted = false,
): Promise<{ status: "started" | "succeeded" | "failed"; attemptNo: number }> {
  const [attempt] = await tx.select({ status: publicationAttempts.status, attemptNo: publicationAttempts.attemptNo })
    .from(publicationAttempts).where(and(
      eq(publicationAttempts.id, attemptId),
      eq(publicationAttempts.publicationId, publication.id),
      eq(publicationAttempts.workspaceId, publication.workspaceId),
    )).limit(1).for("update");
  if (!attempt) throw new ContentConflictError("Publication attempt changed");
  const [max] = await tx.select({ value: sql<number>`coalesce(max(${publicationAttempts.attemptNo}), 0)::int` })
    .from(publicationAttempts).where(eq(publicationAttempts.publicationId, publication.id));
  if (attempt.attemptNo !== (max?.value ?? 0)) throw new ContentConflictError("Publication attempt is stale");
  if (requireStarted && attempt.status !== "started") throw new ContentConflictError("Publication attempt is not active");
  return attempt as { status: "started" | "succeeded" | "failed"; attemptNo: number };
}

async function finishAttemptInTransaction(
  tx: Database,
  publication: PublicationRow,
  attemptId: string,
  status: "succeeded" | "failed",
  response?: Record<string, unknown>,
  error?: string,
  now = new Date(),
): Promise<"started" | "succeeded" | "failed"> {
  const attempt = await assertCurrentPublicationAttempt(tx, publication, attemptId);
  if (attempt.status === "started") {
    await tx.update(publicationAttempts).set({
      status,
      response: response ?? {},
      error: redactPublicationError(error ?? "").slice(0, 4_000) || null,
      finishedAt: now,
    }).where(and(
      eq(publicationAttempts.id, attemptId),
      eq(publicationAttempts.publicationId, publication.id),
      eq(publicationAttempts.workspaceId, publication.workspaceId),
      eq(publicationAttempts.status, "started"),
    ));
    return "started";
  }
  // Replaying the same terminal callback is idempotent. A succeeded attempt is
  // never downgraded by a later failure callback after a lost response.
  if (attempt.status !== status && !(attempt.status === "succeeded" && status === "failed")) {
    throw new ContentConflictError("Publication attempt changed");
  }
  return attempt.status;
}

async function enqueueOutbox(
  tx: Database,
  input: { publication: PublicationRow; eventType: string; payload: Record<string, unknown>; dedupeKey?: string },
): Promise<void> {
  await enqueueNotificationOutbox(tx, {
    workspaceId: input.publication.workspaceId,
    eventType: input.eventType,
    aggregateType: "publication",
    aggregateId: input.publication.id,
    dedupeKey: input.dedupeKey ?? `${input.eventType}:${input.publication.id}`,
    payload: input.payload,
  });
}

export async function markPublicationPublished(
  db: Database,
  input: {
    publicationId: string;
    expectedItemRevision: number;
    liveUrl: string;
    commitSha: string | null;
    attemptId?: string;
    response?: Record<string, unknown>;
    now?: Date;
  },
): Promise<{ item: ContentItemRow; publication: PublicationRow }> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (publication.status === "published") {
      if (input.attemptId) {
        const attemptStatus = await finishAttemptInTransaction(tx, publication, input.attemptId, "succeeded", input.response, undefined, input.now ?? new Date());
        if (attemptStatus === "failed") throw new ContentConflictError("Publication attempt already failed");
      }
      const item = await lockItem(tx, publication.itemId);
      return { item, publication };
    }
    if (publication.status !== "verifying") throw new ContentConflictError("Publication is not ready for live verification");
    if (!input.attemptId) throw new ContentConflictError("Publication completion requires an attempt");
    if (input.commitSha !== publication.commitSha) throw new ContentConflictError("Verified commit does not match the publication PR");
    const now = input.now ?? new Date();
    const attemptStatus = await finishAttemptInTransaction(tx, publication, input.attemptId, "succeeded", input.response, undefined, now);
    if (attemptStatus === "failed") throw new ContentConflictError("Publication attempt already failed");
    const item = await lockItem(tx, publication.itemId);
    if (item.revision !== input.expectedItemRevision || item.status !== "publishing") throw new ContentConflictError();
    if (publication.operation === "rollback" && item.liveVersionId === publication.versionId) {
      throw new ContentConflictError("Rollback version is already live");
    }
    const updatedPublications = await tx.update(publications).set({
      status: "published",
      liveVerifiedAt: now,
      publishedAt: now,
      commitSha: input.commitSha,
      error: null,
      updatedAt: now,
    }).where(eq(publications.id, publication.id)).returning();
    const updatedPublication = updatedPublications[0];
    if (!updatedPublication) throw new ContentConflictError();
    if (publication.operation === "rollback" && item.liveVersionId) {
      await tx.update(publications).set({ status: "rolled_back", updatedAt: now })
        .where(and(
          eq(publications.itemId, item.id),
          eq(publications.targetId, publication.targetId),
          eq(publications.versionId, item.liveVersionId),
          eq(publications.status, "published"),
        ));
    }
    const updatedItems = await tx.update(contentItems).set({
      status: "published",
      liveVersionId: publication.versionId,
      revision: sql`${contentItems.revision} + 1`,
      updatedAt: now,
    }).where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision))).returning();
    const updatedItem = updatedItems[0];
    if (!updatedItem) throw new ContentConflictError();
    if (publication.operation === "rollback" && item.liveVersionId) {
      await tx.insert(contentRefreshEvents).values({
        workspaceId: publication.workspaceId,
        itemId: item.id,
        fromVersionId: item.liveVersionId,
        toVersionId: publication.versionId,
        reason: "Ручной откат на предыдущую опубликованную версию",
        trigger: "manual",
      });
    }
    await enqueueOutbox(tx, {
      publication: updatedPublication,
      eventType: publication.operation === "rollback" ? "content.rolled_back" : "content.published",
      payload: { itemId: item.id, versionId: publication.versionId, targetId: publication.targetId, liveUrl: input.liveUrl, prUrl: publication.prUrl },
    });
    return { item: updatedItem, publication: updatedPublication };
  });
}

export function publicationFailureStatus(operation: "publish" | "rollback"): "approved" | "published" {
  return operation === "rollback" ? "published" : "approved";
}

export async function markPublicationFailed(
  db: Database,
  input: { publicationId: string; expectedItemRevision: number; error: string; attemptId?: string; now?: Date },
): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [publication] = await tx.select().from(publications).where(and(
      eq(publications.id, input.publicationId),
      eq(publications.workspaceId, workspace()),
    )).limit(1).for("update");
    if (!publication) throw new NotFoundError("Publication not found");
    if (["published", "rolled_back", "failed"].includes(publication.status)) return;
    const now = input.now ?? new Date();
    const error = redactPublicationError(input.error).slice(0, 4_000);
    if (!input.attemptId) {
      const [started] = await tx.select({ id: publicationAttempts.id }).from(publicationAttempts).where(and(
        eq(publicationAttempts.publicationId, publication.id),
        eq(publicationAttempts.workspaceId, publication.workspaceId),
        eq(publicationAttempts.status, "started"),
      )).limit(1);
      if (started) throw new ContentConflictError("Active publication failure requires the current attempt");
      // Rows created before durable artifacts were introduced can reach verify
      // handling without an attempt. Reconcile only that legacy state; normal
      // post-PR failures must carry the fenced attempt identity.
      const legacyWithoutArtifact = !publication.releaseArtifact
        && (publication.status === "pr_open" || publication.status === "verifying");
      if (publication.status !== "publishing" && !legacyWithoutArtifact) {
        throw new ContentConflictError("Active publication failure requires an attempt");
      }
    }
    const attemptStatus = input.attemptId
      ? await finishAttemptInTransaction(tx, publication, input.attemptId, "failed", {}, error, now)
      : undefined;
    // The PR transaction committed but its response was lost. Keep the durable
    // pr_open state and succeeded attempt for an idempotent release retry.
    if (publication.status === "pr_open" && attemptStatus === "succeeded") return;
    const item = await lockItem(tx, publication.itemId);
    if (item.revision !== input.expectedItemRevision || item.status !== "publishing") throw new ContentConflictError();
    const [updatedPublication] = await tx.update(publications).set({
      status: "failed",
      error,
      updatedAt: now,
    }).where(eq(publications.id, publication.id)).returning();
    if (!updatedPublication) throw new ContentConflictError();
    const restored = await tx.update(contentItems).set({
      status: publicationFailureStatus(publication.operation as "publish" | "rollback"),
      revision: sql`${contentItems.revision} + 1`,
      updatedAt: now,
    }).where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision))).returning();
    if (!restored[0]) throw new ContentConflictError();
    await enqueueOutbox(tx, {
      publication: updatedPublication,
      eventType: "content.publication_failed",
      // A publication can fail, restart, and fail again. Each terminal failure
      // transition needs its own event; the row lock makes a fresh key safe.
      dedupeKey: `content.publication_failed:${publication.id}:${randomUUID()}`,
      payload: { itemId: item.id, versionId: publication.versionId, targetId: publication.targetId, error: error.slice(0, 1_000) },
    });
  });
}

export async function getPublicationVersion(
  db: Database,
  publicationId: string,
): Promise<ContentVersionRow> {
  const publication = await getPublication(db, { publicationId });
  return getContentVersion(db, publication.itemId, publication.versionId);
}
