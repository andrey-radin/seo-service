import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import { contentAssets, contentItems, contentVersions } from "../schema/index";
import { assertProjectAccess, type Actor } from "./access";
import { ContentConflictError, ContentValidationError } from "./content";

/** Tenant/project boundary for local, deterministic content assets. */
export interface LocalContentAssetInput {
  projectId: string;
  itemId: string;
  versionId: string;
  kind: "cover";
  path: string;
  alt: string;
  license: string;
  mimeType: "image/svg+xml";
  width: number;
  height: number;
  status: "ready";
  metadata: Record<string, unknown>;
}

function workspace(): string {
  const value = currentWorkspaceId();
  if (!value) throw new Error("Content asset operation requires workspace scope");
  return value;
}

function assertActor(actor: Actor): void {
  if (workspace() !== actor.workspaceId) throw new ContentValidationError("Workspace mismatch");
}

function validateRecord(input: LocalContentAssetInput): void {
  assertActorForRecord(input, input.alt, input.license);
  if (!input.path || input.path.length > 4_096 || input.path.includes("\0") || /^https?:\/\//iu.test(input.path)) {
    throw new ContentValidationError("Content asset must have a local path");
  }
  if (!Number.isInteger(input.width) || input.width < 1 || input.width > 4_096
    || !Number.isInteger(input.height) || input.height < 1 || input.height > 4_096) {
    throw new ContentValidationError("Invalid content asset dimensions");
  }
  const dedupeKey = input.metadata.dedupeKey;
  const sha256 = input.metadata.sha256;
  const bytes = input.metadata.bytes;
  if (typeof dedupeKey !== "string" || !dedupeKey || dedupeKey.length > 200
    || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(sha256)
    || !Number.isInteger(bytes) || (bytes as number) < 1) {
    throw new ContentValidationError("Local content asset metadata is incomplete");
  }
}

function assertActorForRecord(
  input: Pick<LocalContentAssetInput, "projectId" | "itemId" | "versionId" | "kind" | "mimeType" | "status">,
  alt: string,
  license: string,
): void {
  if (!alt.trim() || !license.trim()) throw new ContentValidationError("Content asset alt and license are required");
  if (input.kind !== "cover" || input.mimeType !== "image/svg+xml" || input.status !== "ready") {
    throw new ContentValidationError("Unsupported local content asset record");
  }
}

async function ownedVersion(
  db: Database,
  actor: Actor,
  input: Pick<LocalContentAssetInput, "projectId" | "itemId" | "versionId">,
  lockedItem?: typeof contentItems.$inferSelect,
): Promise<typeof contentVersions.$inferSelect> {
  const item = lockedItem ?? await db.select().from(contentItems).where(and(
    eq(contentItems.id, input.itemId),
    eq(contentItems.workspaceId, actor.workspaceId),
  )).limit(1).then((rows) => rows[0]);
  if (!item || item.projectId !== input.projectId || item.workspaceId !== actor.workspaceId || item.kind !== "article") {
    throw new ContentValidationError("Content asset item belongs to another project or workspace");
  }
  const [version] = await db.select().from(contentVersions).where(and(
    eq(contentVersions.id, input.versionId),
    eq(contentVersions.itemId, input.itemId),
    eq(contentVersions.workspaceId, actor.workspaceId),
  )).limit(1);
  if (!version) throw new ContentValidationError("Content asset version belongs to another item or workspace");
  return version;
}

/** Fail before writing bytes to disk when item/version ownership is not exact. */
export async function assertLocalContentAssetOwnership(
  db: Database,
  actor: Actor,
  input: Pick<LocalContentAssetInput, "projectId" | "itemId" | "versionId">,
): Promise<void> {
  assertActor(actor);
  await assertProjectAccess(db, actor, input.projectId);
  await ownedVersion(db, actor, input);
}

/**
 * Serializes retries on the content item and reuses the deterministic asset.
 * No content item/version/publication state is changed by this operation.
 */
export async function recordLocalContentAsset(
  db: Database,
  actor: Actor,
  input: LocalContentAssetInput,
): Promise<{ asset: typeof contentAssets.$inferSelect; reused: boolean }> {
  assertActor(actor);
  validateRecord(input);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [item] = await tx.select().from(contentItems).where(and(
      eq(contentItems.id, input.itemId),
      eq(contentItems.workspaceId, workspace()),
    )).for("update").limit(1);
    if (!item) throw new ContentValidationError("Content asset item not found");
    await assertProjectAccess(tx, actor, item.projectId);
    await ownedVersion(tx, actor, input, item);

    const dedupeKey = input.metadata.dedupeKey as string;
    const [existing] = await tx.select().from(contentAssets).where(and(
      eq(contentAssets.workspaceId, actor.workspaceId),
      eq(contentAssets.itemId, input.itemId),
      eq(contentAssets.versionId, input.versionId),
      eq(contentAssets.kind, "cover"),
      sql`${contentAssets.metadata}->>'dedupeKey' = ${dedupeKey}`,
    )).limit(1);
    if (existing) {
      if (existing.path !== input.path || existing.alt !== input.alt
        || existing.license !== input.license || existing.mimeType !== input.mimeType
        || existing.width !== input.width || existing.height !== input.height
        || existing.status !== input.status
        || existing.metadata.sha256 !== input.metadata.sha256
        || existing.metadata.bytes !== input.metadata.bytes) {
        throw new ContentConflictError("Deterministic content asset already exists with different bytes or metadata");
      }
      return { asset: existing, reused: true };
    }

    const rows = await tx.insert(contentAssets).values({
      workspaceId: actor.workspaceId,
      itemId: input.itemId,
      versionId: input.versionId,
      kind: input.kind,
      path: input.path,
      url: null,
      alt: input.alt,
      license: input.license,
      mimeType: input.mimeType,
      width: input.width,
      height: input.height,
      status: input.status,
      metadata: input.metadata,
    }).returning();
    const asset = rows[0];
    if (!asset) throw new Error("Content asset insert returned no row");
    return { asset, reused: false };
  });
}
