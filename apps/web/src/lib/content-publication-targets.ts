import { and, desc, eq, isNull, or } from "drizzle-orm";
import {
  ContentValidationError,
  NotFoundError,
  assertProjectAccess,
  assertPublicationCredentialAccess,
  credentials,
  publicationTargets,
  writeAuditLog,
  type Actor,
  type Database,
} from "@seo/db";

/** Web-owned target management until equivalent repository exports are available. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listContentPublicationTargets(db: Database, actor: Actor, projectId: string) {
  await assertProjectAccess(db, actor, projectId);
  return db.select().from(publicationTargets).where(and(
    eq(publicationTargets.workspaceId, actor.workspaceId),
    eq(publicationTargets.projectId, projectId),
  )).orderBy(desc(publicationTargets.createdAt)).limit(200);
}

export async function listContentCredentialChoices(db: Database, actor: Actor, projectId: string) {
  await assertProjectAccess(db, actor, projectId);
  return db.select({
    id: credentials.id,
    provider: credentials.provider,
    scope: credentials.scope,
    kind: credentials.kind,
    status: credentials.status,
    projectId: credentials.projectId,
  }).from(credentials).where(and(
    eq(credentials.workspaceId, actor.workspaceId),
    or(eq(credentials.projectId, projectId), isNull(credentials.projectId)),
    eq(credentials.provider, "github"),
    eq(credentials.kind, "static"),
    eq(credentials.status, "valid"),
  )).orderBy(credentials.provider, credentials.createdAt).limit(200);
}

async function assertCredential(db: Database, actor: Actor, projectId: string, credentialId: string) {
  const [credential] = await db.select({
    id: credentials.id,
    workspaceId: credentials.workspaceId,
    scope: credentials.scope,
    provider: credentials.provider,
    kind: credentials.kind,
    status: credentials.status,
    projectId: credentials.projectId,
  }).from(credentials).where(and(
    eq(credentials.id, credentialId),
    eq(credentials.workspaceId, actor.workspaceId),
    or(eq(credentials.projectId, projectId), isNull(credentials.projectId)),
  )).limit(1).for("update");
  if (!credential) throw new NotFoundError("Credential not found");
  if (credential.provider !== "github" || credential.kind !== "static" || credential.status !== "valid") {
    throw new ContentValidationError("Требуется валидная статическая GitHub-учётная запись");
  }
  return credential;
}

function assertTargetCredential(input: {
  actor: Actor;
  target: { id: string; workspaceId: string; projectId: string; credentialId: string; adapter: string; enabled: boolean };
  credential: Awaited<ReturnType<typeof assertCredential>>;
}) {
  assertPublicationCredentialAccess({
    actor: input.actor,
    // Credentials are validated even while a target is being created/edited as disabled.
    target: { ...input.target, enabled: true },
    credential: input.credential,
  });
}

function assertTargetConfig(target: { adapter: string; contentPath: string }) {
  if (target.adapter !== "github_pr") throw new ContentValidationError("Поддерживаются только GitHub PR цели");
  const parts = target.contentPath.replace(/\\/g, "/").split("/");
  if (target.contentPath.startsWith("/") || parts.some((part) => !part || part === "." || part === "..")) {
    throw new ContentValidationError("Unsafe publication contentPath");
  }
}

export async function createContentPublicationTarget(
  db: Database,
  actor: Actor,
  projectId: string,
  input: {
    name: string;
    adapter: "github_pr";
    repository: string;
    baseBranch: string;
    contentPath: string;
    liveUrl: string;
    credentialId: string;
    enabled: boolean;
  },
) {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await assertProjectAccess(tx, actor, projectId);
    assertTargetConfig(input);
    const credential = await assertCredential(tx, actor, projectId, input.credentialId);
    assertTargetCredential({
      actor,
      target: { id: "pending", workspaceId: actor.workspaceId, projectId, credentialId: input.credentialId, adapter: input.adapter, enabled: input.enabled },
      credential,
    });
    const [target] = await tx.insert(publicationTargets).values({
      workspaceId: actor.workspaceId,
      projectId,
      ...input,
    }).returning();
    if (!target) throw new Error("Publication target insert returned no row");
    await writeAuditLog(tx, {
      userId: actor.userId,
      action: "content.publication_target.create",
      target: `publication_target:${target.id}`,
      meta: { projectId },
    });
    return target;
  });
}

export async function updateContentPublicationTarget(
  db: Database,
  actor: Actor,
  projectId: string,
  targetId: string,
  input: Partial<{
    name: string;
    repository: string;
    baseBranch: string;
    contentPath: string;
    liveUrl: string;
    credentialId: string;
    enabled: boolean;
  }>,
) {
  if (!UUID_RE.test(targetId)) throw new NotFoundError("Publication target not found");
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await assertProjectAccess(tx, actor, projectId);
    const [existing] = await tx.select().from(publicationTargets).where(and(
      eq(publicationTargets.id, targetId),
      eq(publicationTargets.workspaceId, actor.workspaceId),
      eq(publicationTargets.projectId, projectId),
    )).limit(1).for("update");
    if (!existing) throw new NotFoundError("Publication target not found");
    const candidate = { ...existing, ...input };
    assertTargetConfig(candidate);
    const credentialChanged = input.credentialId !== undefined && input.credentialId !== existing.credentialId;
    if (candidate.enabled || credentialChanged) {
      const credential = await assertCredential(tx, actor, projectId, candidate.credentialId);
      assertTargetCredential({ actor, target: candidate, credential });
    }
    const [target] = await tx.update(publicationTargets).set({ ...input, updatedAt: new Date() })
      .where(eq(publicationTargets.id, existing.id)).returning();
    if (!target) throw new NotFoundError("Publication target not found");
    await writeAuditLog(tx, {
      userId: actor.userId,
      action: "content.publication_target.update",
      target: `publication_target:${target.id}`,
      meta: { projectId, enabled: target.enabled },
    });
    return target;
  });
}

export async function deleteContentPublicationTarget(
  db: Database,
  actor: Actor,
  projectId: string,
  targetId: string,
) {
  if (!UUID_RE.test(targetId)) throw new NotFoundError("Publication target not found");
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await assertProjectAccess(tx, actor, projectId);
    const [existing] = await tx.select().from(publicationTargets).where(and(
      eq(publicationTargets.id, targetId),
      eq(publicationTargets.workspaceId, actor.workspaceId),
      eq(publicationTargets.projectId, projectId),
    )).limit(1).for("update");
    if (!existing) throw new NotFoundError("Publication target not found");
    // Publications reference targets with ON DELETE RESTRICT. Logical deletion
    // disables new releases while preserving the immutable publication audit trail.
    const [target] = await tx.update(publicationTargets).set({ enabled: false, updatedAt: new Date() })
      .where(eq(publicationTargets.id, existing.id)).returning();
    if (!target) throw new NotFoundError("Publication target not found");
    await writeAuditLog(tx, {
      userId: actor.userId,
      action: "content.publication_target.delete",
      target: `publication_target:${target.id}`,
      meta: { projectId, logicalDelete: true },
    });
    return target;
  });
}

export async function getContentPublicationTarget(db: Database, actor: Actor, projectId: string, targetId: string) {
  if (!UUID_RE.test(targetId)) throw new NotFoundError("Publication target not found");
  await assertProjectAccess(db, actor, projectId);
  const [target] = await db.select().from(publicationTargets).where(and(
    eq(publicationTargets.id, targetId),
    eq(publicationTargets.workspaceId, actor.workspaceId),
    eq(publicationTargets.projectId, projectId),
  )).limit(1);
  if (!target) throw new NotFoundError("Publication target not found");
  if (!target.enabled) throw new ContentValidationError("Publication target is disabled");
  assertTargetConfig(target);
  return target;
}

export async function getUsableContentPublicationTarget(db: Database, actor: Actor, projectId: string, targetId: string) {
  const target = await getContentPublicationTarget(db, actor, projectId, targetId);
  const credential = await assertCredential(db, actor, projectId, target.credentialId);
  assertTargetCredential({ actor, target, credential });
  return target;
}
