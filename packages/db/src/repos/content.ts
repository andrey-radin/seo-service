import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  assertContentTransition,
  contentStateSchema,
  REQUIRED_BLOCKING_GATE_IDS,
  type ContentState,
} from "@seo/shared";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import {
  contentFacts,
  contentAssets,
  contentGateResults,
  contentItems,
  contentKeywordClaims,
  contentRefreshEvents,
  contentReviews,
  contentSources,
  contentVersions,
  projects,
  users,
} from "../schema/index";
import { assertProjectAccess, NotFoundError, type Actor } from "./access";
import { writeAuditLog } from "./audit";

export class ContentConflictError extends Error {
  constructor(message = "Content item changed; reload and retry") {
    super(message);
    this.name = "ContentConflictError";
  }
}

export class ContentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentValidationError";
  }
}

export interface ContentSourceInput {
  id: string;
  url: string;
  title: string;
  excerpt: string;
  publishedAt?: string;
  checkedAt?: string;
  license?: string;
}

export interface CreateContentItemInput {
  projectId: string;
  contentId?: string;
  refreshFromVersionId?: string;
  refreshReason?: string;
  slug: string;
  primaryUrl?: string;
  language?: string;
  ownerId?: string;
}

export interface AppendContentVersionInput {
  itemId: string;
  expectedRevision: number;
  expectedStatus: string;
  targetStatus: string;
  stage: "plan" | "brief" | "draft" | "fact_checked";
  content: unknown;
  metadata?: Record<string, unknown>;
  schemaVersion: string;
  promptVersion?: string | null;
  model?: string | null;
  parentVersionId?: string | null;
  runId?: string | null;
  actorId: string | null;
  setAsDraft?: boolean;
}

export interface ReviewContentInput {
  itemId: string;
  versionId: string;
  decision: "approve" | "reject" | "request_changes";
  comment?: string;
}

function workspace(): string {
  const value = currentWorkspaceId();
  if (!value) throw new Error("Content operation requires workspace scope");
  return value;
}

function assertActor(actor: Actor): void {
  if (workspace() !== actor.workspaceId) throw new ContentValidationError("Workspace mismatch");
}

function contentState(value: string): ContentState {
  const parsed = contentStateSchema.safeParse(value);
  if (!parsed.success) throw new ContentValidationError(`Unknown content state: ${value}`);
  return parsed.data;
}

export function contentHash(content: unknown): string {
  return createHash("sha256").update(stableJson(content)).digest("hex");
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

async function lockItem(tx: Database, itemId: string): Promise<typeof contentItems.$inferSelect> {
  const rows = await tx
    .select()
    .from(contentItems)
    .where(and(eq(contentItems.id, itemId), eq(contentItems.workspaceId, workspace())))
    .limit(1)
    .for("update");
  const item = rows[0];
  if (!item) throw new NotFoundError("Content item not found");
  return item;
}

async function assertVersionItem(
  tx: Database,
  versionId: string,
  itemId?: string,
): Promise<string> {
  const [version] = await tx
    .select({ itemId: contentVersions.itemId })
    .from(contentVersions)
    .where(and(eq(contentVersions.id, versionId), eq(contentVersions.workspaceId, workspace())))
    .limit(1);
  if (!version || (itemId && version.itemId !== itemId)) {
    throw new ContentValidationError("Content version belongs to another item");
  }
  return version.itemId;
}

export interface ContentPreflightConflicts {
  ownershipConflicts: string[];
  urlConflicts: string[];
  clusterConflicts: string[];
}

/** Дешёвая проверка до SERP/LLM: домен владельца, canonical URL и кластер. */
export async function getContentPreflightConflicts(
  db: Database,
  actor: Actor,
  input: { itemId: string; primaryUrl?: string; clusterId?: string },
): Promise<ContentPreflightConflicts> {
  const item = await getContentItem(db, actor, input.itemId);
  await assertProjectAccess(db, actor, item.projectId);
  const [project] = await db.select({ domain: projects.domain }).from(projects)
    .where(and(eq(projects.id, item.projectId), eq(projects.workspaceId, actor.workspaceId))).limit(1);
  if (!project) throw new NotFoundError("Project not found");
  const conflicts: ContentPreflightConflicts = { ownershipConflicts: [], urlConflicts: [], clusterConflicts: [] };
  if (input.primaryUrl) {
    const host = new URL(input.primaryUrl).hostname.toLocaleLowerCase();
    const domain = project.domain.toLocaleLowerCase().replace(/^www\./u, "");
    if (host !== domain && !host.endsWith(`.${domain}`)) {
      conflicts.ownershipConflicts.push(`primaryUrl ${input.primaryUrl} не принадлежит домену ${project.domain}`);
    }
  }
  const others = await db.select({ id: contentItems.id, primaryUrl: contentItems.primaryUrl, status: contentItems.status })
    .from(contentItems).where(and(
      eq(contentItems.projectId, item.projectId),
      eq(contentItems.workspaceId, actor.workspaceId),
      ne(contentItems.id, item.id),
      ne(contentItems.status, "archived"),
    )).limit(1000);
  const canonical = input.primaryUrl ? canonicalContentUrl(input.primaryUrl) : null;
  if (canonical) {
    for (const other of others) {
      if (other.primaryUrl && canonicalContentUrl(other.primaryUrl) === canonical) {
        conflicts.urlConflicts.push(`URL уже занят контентом ${other.id}`);
      }
    }
  }
  if (input.clusterId) {
    const rows = await db.select({ itemId: contentVersions.itemId }).from(contentVersions)
      .innerJoin(contentItems, and(
        eq(contentItems.id, contentVersions.itemId),
        eq(contentItems.workspaceId, actor.workspaceId),
        ne(contentItems.id, item.id),
      ))
      .where(and(
        eq(contentVersions.workspaceId, actor.workspaceId),
        eq(contentVersions.stage, "plan"),
        sql`${contentVersions.content}->>'clusterId' = ${input.clusterId}`,
      )).limit(100);
    for (const row of rows) conflicts.clusterConflicts.push(`Кластер уже используется контентом ${row.itemId}`);
  }
  return conflicts;
}

export function canonicalContentUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  url.hostname = url.hostname.toLocaleLowerCase();
  url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
  return url.toString();
}

export async function createContentItem(
  db: Database,
  actor: Actor,
  input: CreateContentItemInput,
): Promise<typeof contentItems.$inferSelect> {
  assertActor(actor);
  await assertProjectAccess(db, actor, input.projectId);
  const ownerId = input.ownerId ?? actor.userId;
  if (input.ownerId && input.ownerId !== actor.userId && actor.role !== "admin") {
    throw new ContentValidationError("Only an administrator can assign another owner");
  }
  const [owner] = await db
    .select({ id: users.id, workspaceId: users.workspaceId })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  if (!owner || owner.workspaceId !== actor.workspaceId) throw new NotFoundError("Owner not found");

  if (input.refreshFromVersionId) {
    if (!input.contentId) throw new ContentValidationError("contentId is required for refresh");
    const [source] = await db
      .select({ itemId: contentVersions.itemId })
      .from(contentVersions)
      .where(and(eq(contentVersions.id, input.refreshFromVersionId), eq(contentVersions.workspaceId, workspace())))
      .limit(1);
    if (!source || source.itemId !== input.contentId) {
      throw new ContentValidationError("refreshFromVersionId must belong to contentId");
    }
    if (!input.refreshReason?.trim()) throw new ContentValidationError("refreshReason is required");
  }

  if (input.contentId) {
    const [existing] = await db
      .select()
      .from(contentItems)
      .where(and(eq(contentItems.id, input.contentId), eq(contentItems.workspaceId, workspace())))
      .limit(1);
    if (!existing || existing.projectId !== input.projectId) throw new NotFoundError("Content item not found");
    if (existing.slug !== input.slug) throw new ContentConflictError("Content slug does not match the existing item");
    return existing;
  }

  try {
    const rows = await db
      .insert(contentItems)
      .values({
        id: input.contentId,
        workspaceId: actor.workspaceId,
        projectId: input.projectId,
        slug: input.slug,
        primaryUrl: input.primaryUrl ?? null,
        language: input.language ?? "ru",
        ownerId,
        status: "planned",
      })
      .returning();
    const item = rows[0];
    if (!item) throw new Error("Content item insert returned no row");
    await writeAuditLog(db, {
      userId: actor.userId,
      action: "content.item.create",
      target: `content:${item.id}`,
      meta: { projectId: item.projectId, slug: item.slug },
    });
    return item;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new ContentConflictError("Content slug already exists");
    throw error;
  }
}

export async function transitionContentItem(
  db: Database,
  input: {
    itemId: string;
    expectedRevision: number;
    expectedStatus: string;
    targetStatus: string;
  },
): Promise<typeof contentItems.$inferSelect> {
  assertContentTransition(contentState(input.expectedStatus), contentState(input.targetStatus));
  const rows = await db
    .update(contentItems)
    .set({ status: input.targetStatus, revision: sql`${contentItems.revision} + 1`, updatedAt: new Date() })
    .where(and(
      eq(contentItems.id, input.itemId),
      eq(contentItems.workspaceId, workspace()),
      eq(contentItems.revision, input.expectedRevision),
      eq(contentItems.status, input.expectedStatus),
    ))
    .returning();
  const item = rows[0];
  if (!item) throw new ContentConflictError();
  return item;
}

export async function appendContentVersion(
  db: Database,
  input: AppendContentVersionInput,
): Promise<{ item: typeof contentItems.$inferSelect; version: typeof contentVersions.$inferSelect }> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const item = await lockItem(tx, input.itemId);
    if (item.revision !== input.expectedRevision || item.status !== input.expectedStatus) {
      throw new ContentConflictError();
    }
    if (item.status !== input.targetStatus) {
      assertContentTransition(contentState(item.status), contentState(input.targetStatus));
    }
    if (input.parentVersionId) {
      const [parent] = await tx
        .select({ itemId: contentVersions.itemId })
        .from(contentVersions)
        .where(and(eq(contentVersions.id, input.parentVersionId), eq(contentVersions.workspaceId, workspace())))
        .limit(1);
      if (!parent || parent.itemId !== item.id) throw new ContentValidationError("Parent version belongs to another item");
    }
    const [max] = await tx
      .select({ value: sql<number>`coalesce(max(${contentVersions.versionNo}), 0)::int` })
      .from(contentVersions)
      .where(eq(contentVersions.itemId, item.id));
    const versionRows = await tx
      .insert(contentVersions)
      .values({
        workspaceId: item.workspaceId,
        itemId: item.id,
        versionNo: (max?.value ?? 0) + 1,
        stage: input.stage,
        content: input.content,
        metadata: input.metadata ?? {},
        contentHash: contentHash(input.content),
        schemaVersion: input.schemaVersion,
        promptVersion: input.promptVersion ?? null,
        model: input.model ?? null,
        parentVersionId: input.parentVersionId ?? null,
        runId: input.runId ?? null,
        createdBy: input.actorId,
      })
      .returning();
    const version = versionRows[0];
    if (!version) throw new Error("Content version insert returned no row");
    const updated = await tx
      .update(contentItems)
      .set({
        status: input.targetStatus,
        revision: sql`${contentItems.revision} + 1`,
        updatedAt: new Date(),
        ...(input.setAsDraft ? { draftVersionId: version.id } : {}),
      })
      .where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision)))
      .returning();
    const updatedItem = updated[0];
    if (!updatedItem) throw new ContentConflictError();
    return { item: updatedItem, version };
  });
}

export async function getContentItem(
  db: Database,
  actor: Actor,
  itemId: string,
): Promise<typeof contentItems.$inferSelect> {
  assertActor(actor);
  const [item] = await db
    .select()
    .from(contentItems)
    .where(and(eq(contentItems.id, itemId), eq(contentItems.workspaceId, actor.workspaceId)))
    .limit(1);
  if (!item) throw new NotFoundError("Content item not found");
  await assertProjectAccess(db, actor, item.projectId);
  return item;
}

export async function listContentItems(
  db: Database,
  actor: Actor,
  projectId: string,
  limit = 100,
): Promise<Array<typeof contentItems.$inferSelect>> {
  assertActor(actor);
  await assertProjectAccess(db, actor, projectId);
  return db
    .select()
    .from(contentItems)
    .where(and(eq(contentItems.projectId, projectId), eq(contentItems.workspaceId, actor.workspaceId)))
    .orderBy(desc(contentItems.updatedAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}

export async function listContentVersionContents(
  db: Database,
  versionIds: string[],
): Promise<Array<{ id: string; content: unknown; metadata: Record<string, unknown> }>> {
  const ids = [...new Set(versionIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (ids.length === 0) return [];
  return db
    .select({ id: contentVersions.id, content: contentVersions.content, metadata: contentVersions.metadata })
    .from(contentVersions)
    .where(and(inArray(contentVersions.id, ids), eq(contentVersions.workspaceId, workspace())));
}

export async function getContentVersion(
  db: Database,
  itemId: string,
  versionId: string,
): Promise<typeof contentVersions.$inferSelect> {
  const [version] = await db
    .select()
    .from(contentVersions)
    .where(and(
      eq(contentVersions.id, versionId),
      eq(contentVersions.itemId, itemId),
      eq(contentVersions.workspaceId, workspace()),
    ))
    .limit(1);
  if (!version) throw new NotFoundError("Content version not found");
  return version;
}

export async function getContentDetail(db: Database, actor: Actor, itemId: string) {
  const item = await getContentItem(db, actor, itemId);
  const versions = await db.select().from(contentVersions)
    .where(and(eq(contentVersions.itemId, itemId), eq(contentVersions.workspaceId, actor.workspaceId)))
    .orderBy(desc(contentVersions.versionNo)).limit(100);
  const reviews = await db.select().from(contentReviews)
    .where(and(eq(contentReviews.itemId, itemId), eq(contentReviews.workspaceId, actor.workspaceId)))
    .orderBy(desc(contentReviews.createdAt)).limit(100);
  const sources = await db.select().from(contentSources)
    .where(and(eq(contentSources.itemId, itemId), eq(contentSources.workspaceId, actor.workspaceId)))
    // Bulk upserts share transaction-stable timestamps; the UUID primary key
    // makes concurrent release builders receive the same source order.
    .orderBy(contentSources.createdAt, contentSources.id).limit(100);
  const gates = item.draftVersionId
    ? await db.select().from(contentGateResults)
      .where(and(eq(contentGateResults.versionId, item.draftVersionId), eq(contentGateResults.workspaceId, actor.workspaceId)))
      .orderBy(contentGateResults.gateId)
    : [];
  return { item, versions, reviews, sources, gates };
}

export async function upsertContentSources(
  db: Database,
  input: { itemId: string; sources: readonly ContentSourceInput[] },
): Promise<Array<typeof contentSources.$inferSelect>> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const item = await lockItem(tx, input.itemId);
    const result: Array<typeof contentSources.$inferSelect> = [];
    for (const source of input.sources) {
      const rows = await tx
        .insert(contentSources)
        .values({
          workspaceId: item.workspaceId,
          itemId: item.id,
          externalRef: source.id,
          url: source.url,
          title: source.title,
          excerpt: source.excerpt,
          publishedAt: source.publishedAt ?? null,
          checkedAt: source.checkedAt ? new Date(source.checkedAt) : null,
          license: source.license ?? null,
        })
        .onConflictDoUpdate({
          target: [contentSources.itemId, contentSources.externalRef],
          set: {
            url: source.url,
            title: source.title,
            excerpt: source.excerpt,
            publishedAt: source.publishedAt ?? null,
            checkedAt: source.checkedAt ? new Date(source.checkedAt) : null,
            license: source.license ?? null,
            verificationStatus: "unverified",
            verifiedAt: null,
            evidenceSha256: null,
            failureReason: null,
          },
        })
        .returning();
      const row = rows[0];
      if (row) result.push(row);
    }
    return result;
  });
}

export async function markContentSourceVerified(
  db: Database,
  input: { sourceId: string; evidenceSha256: string; verifiedAt?: Date },
): Promise<void> {
  await db.update(contentSources)
    .set({
      verificationStatus: "verified",
      verifiedAt: input.verifiedAt ?? new Date(),
      checkedAt: input.verifiedAt ?? new Date(),
      evidenceSha256: input.evidenceSha256,
      failureReason: null,
    })
    .where(and(eq(contentSources.id, input.sourceId), eq(contentSources.workspaceId, workspace())));
}

export async function markContentSourceFailed(
  db: Database,
  input: { sourceId: string; reason: string },
): Promise<void> {
  await db.update(contentSources)
    .set({ verificationStatus: "failed", failureReason: input.reason.slice(0, 2_000), verifiedAt: null })
    .where(and(eq(contentSources.id, input.sourceId), eq(contentSources.workspaceId, workspace())));
}

export async function replaceContentFacts(
  db: Database,
  input: {
    itemId: string;
    versionId: string;
    facts: Array<{ claim: string; sourceIds: string[]; status: "supported" | "unsupported" | "unverified" | "stale"; evidenceRefs?: string[]; detail?: string }>;
  },
): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await lockItem(tx, input.itemId);
    await assertVersionItem(tx, input.versionId, input.itemId);
    await tx.delete(contentFacts).where(and(
      eq(contentFacts.versionId, input.versionId),
      eq(contentFacts.workspaceId, workspace()),
    ));
    if (input.facts.length > 0) {
      await tx.insert(contentFacts).values(input.facts.map((fact) => ({
        workspaceId: workspace(),
        itemId: input.itemId,
        versionId: input.versionId,
        claim: fact.claim,
        sourceIds: fact.sourceIds,
        status: fact.status,
        evidenceRefs: fact.evidenceRefs ?? [],
        detail: fact.detail ?? null,
        verifiedAt: new Date(),
      })));
    }
  });
}

export async function replaceKeywordClaims(
  db: Database,
  input: {
    versionId: string;
    claims: Array<{ phrase: string; required?: boolean; present: boolean; occurrences: number }>;
  },
): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await assertVersionItem(tx, input.versionId);
    await tx.delete(contentKeywordClaims).where(and(
      eq(contentKeywordClaims.versionId, input.versionId),
      eq(contentKeywordClaims.workspaceId, workspace()),
    ));
    if (input.claims.length > 0) {
      await tx.insert(contentKeywordClaims).values(input.claims.map((claim) => ({
        workspaceId: workspace(),
        versionId: input.versionId,
        phrase: claim.phrase,
        required: claim.required ?? true,
        present: claim.present,
        occurrences: claim.occurrences,
      })));
    }
  });
}

export async function saveContentGateResults(
  db: Database,
  input: {
    itemId: string;
    versionId: string;
    results: Array<{ gateId: string; status: "pass" | "fail" | "warn" | "skip" | "error"; blocking: boolean; evaluatorVersion: string; details?: Record<string, unknown>; evidenceRefs?: string[] }>;
  },
): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const itemId = await assertVersionItem(tx, input.versionId);
    if (itemId !== input.itemId) throw new ContentValidationError("Content version belongs to another item");
    await tx.delete(contentGateResults).where(and(
      eq(contentGateResults.versionId, input.versionId),
      eq(contentGateResults.workspaceId, workspace()),
    ));
    if (input.results.length > 0) {
      await tx.insert(contentGateResults).values(input.results.map((result) => ({
        workspaceId: workspace(),
        itemId: input.itemId,
        versionId: input.versionId,
        gateId: result.gateId,
        status: result.status,
        blocking: result.blocking,
        evaluatorVersion: result.evaluatorVersion,
        details: result.details ?? {},
        evidenceRefs: result.evidenceRefs ?? [],
      })));
    }
  });
}

export async function reviewContentVersion(
  db: Database,
  actor: Actor,
  input: ReviewContentInput,
): Promise<{ item: typeof contentItems.$inferSelect; review: typeof contentReviews.$inferSelect }> {
  assertActor(actor);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const item = await lockItem(tx, input.itemId);
    await assertProjectAccess(tx, actor, item.projectId);
    if (item.status !== "review") throw new ContentConflictError("Content is not awaiting review");
    const version = await getContentVersion(tx, item.id, input.versionId);
    if (item.draftVersionId !== version.id) {
      throw new ContentConflictError("Only the current draft version can be reviewed");
    }
    if (version.stage !== "fact_checked") throw new ContentValidationError("Only a fact-checked version can be reviewed");
    if (input.decision !== "approve" && !input.comment?.trim()) {
      throw new ContentValidationError("Comment is required for rejection or requested changes");
    }

    if (input.decision === "approve") {
      const gates = await tx.select().from(contentGateResults).where(and(
        eq(contentGateResults.versionId, version.id),
        eq(contentGateResults.workspaceId, actor.workspaceId),
      )).for("update");
      const byId = new Map(gates.map((gate) => [gate.gateId, gate]));
      const missing = REQUIRED_BLOCKING_GATE_IDS.filter((gateId) => !byId.has(gateId));
      if (missing.length > 0) throw new ContentValidationError(`Missing gate results: ${missing.join(", ")}`);
      const required = new Set<string>(REQUIRED_BLOCKING_GATE_IDS);
      const notPassed = gates.filter((gate) => (required.has(gate.gateId) || gate.blocking) && gate.status !== "pass");
      if (notPassed.length > 0) {
        throw new ContentValidationError(`Blocking content gates must pass before approval: ${notPassed.map((gate) => gate.gateId).join(", ")}`);
      }
    }

    const reviews = await tx.insert(contentReviews).values({
      workspaceId: actor.workspaceId,
      itemId: item.id,
      versionId: version.id,
      reviewerId: actor.userId,
      decision: input.decision,
      comment: input.comment?.trim() || null,
    }).returning();
    const review = reviews[0];
    if (!review) throw new Error("Content review insert returned no row");
    const status = input.decision === "approve" ? "approved" : input.decision === "reject" ? "rejected" : "blocked";
    assertContentTransition(contentState(item.status), contentState(status));
    const rows = await tx.update(contentItems).set({
      status,
      revision: sql`${contentItems.revision} + 1`,
      draftVersionId: version.id,
      updatedAt: new Date(),
    }).where(and(eq(contentItems.id, item.id), eq(contentItems.revision, item.revision))).returning();
    const updated = rows[0];
    if (!updated) throw new ContentConflictError();
    await writeAuditLog(tx, {
      userId: actor.userId,
      action: `content.review.${input.decision}`,
      target: `content:${item.id}:version:${version.id}`,
    });
    return { item: updated, review };
  });
}

export async function listPublishedDuplicateCandidates(
  db: Database,
  input: { projectId: string; excludeItemId: string; limit?: number },
): Promise<Array<{ id: string; url: string | null; versionId: string }>> {
  return db
    .select({ id: contentItems.id, url: contentItems.primaryUrl, versionId: contentVersions.id })
    .from(contentItems)
    .innerJoin(contentVersions, and(
      eq(contentVersions.itemId, contentItems.id),
      eq(contentVersions.id, contentItems.liveVersionId),
    ))
    .where(and(
      eq(contentItems.projectId, input.projectId),
      eq(contentItems.workspaceId, workspace()),
      eq(contentItems.status, "published"),
      ne(contentItems.id, input.excludeItemId),
    ))
    .limit(Math.min(input.limit ?? 200, 500));
}

export async function listContentAssets(
  db: Database,
  input: { itemId: string; versionId?: string },
): Promise<Array<typeof contentAssets.$inferSelect>> {
  return db.select().from(contentAssets).where(and(
    eq(contentAssets.itemId, input.itemId),
    eq(contentAssets.workspaceId, workspace()),
    ...(input.versionId ? [eq(contentAssets.versionId, input.versionId)] : []),
  )).limit(200);
}

export async function recordContentRefresh(
  db: Database,
  input: { itemId: string; fromVersionId?: string | null; toVersionId?: string | null; reason: string; trigger?: "manual" | "decay" | "cannibalization" | "broken_facts" | "schedule" },
): Promise<void> {
  await db.insert(contentRefreshEvents).values({
    workspaceId: workspace(),
    itemId: input.itemId,
    fromVersionId: input.fromVersionId ?? null,
    toVersionId: input.toVersionId ?? null,
    reason: input.reason,
    trigger: input.trigger ?? "manual",
  });
}
