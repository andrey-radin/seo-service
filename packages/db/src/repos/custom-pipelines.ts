import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../client";
import { customPipelineVersions, customPipelines } from "../schema/index";
import type { Actor } from "./access";
import { assertProjectAccess } from "./access";

/**
 * Спека pipeline-formalization: CRUD пользовательских пайплайнов.
 * Spec версионируется: каждая правка steps создаёт новую immutable-версию,
 * run ссылается на версию через frozen plan — старые запуски не меняются.
 */

export interface CustomPipelineRow {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  status: "active" | "disabled";
  currentVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CustomPipelineVersionRow {
  id: string;
  pipelineId: string;
  version: number;
  spec: Record<string, unknown>;
  createdAt: Date;
}

const HEAD_SELECT = {
  id: customPipelines.id,
  projectId: customPipelines.projectId,
  name: customPipelines.name,
  description: customPipelines.description,
  status: customPipelines.status,
  currentVersion: customPipelines.currentVersion,
  createdAt: customPipelines.createdAt,
  updatedAt: customPipelines.updatedAt,
} as const;

export async function listCustomPipelines(
  db: Database,
  projectId: string,
): Promise<CustomPipelineRow[]> {
  return db
    .select(HEAD_SELECT)
    .from(customPipelines)
    .where(eq(customPipelines.projectId, projectId))
    .orderBy(customPipelines.name, customPipelines.id);
}

export async function getCustomPipeline(
  db: Database,
  actor: Actor,
  projectId: string,
  pipelineId: string,
): Promise<CustomPipelineRow | null> {
  await assertProjectAccess(db, actor, projectId);
  const rows = await db
    .select(HEAD_SELECT)
    .from(customPipelines)
    .where(and(eq(customPipelines.projectId, projectId), eq(customPipelines.id, pipelineId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function getCustomPipelineVersion(
  db: Database,
  pipelineId: string,
  version?: number,
): Promise<CustomPipelineVersionRow | null> {
  const conditions = [eq(customPipelineVersions.pipelineId, pipelineId)];
  if (version !== undefined) conditions.push(eq(customPipelineVersions.version, version));
  const rows = await db
    .select({
      id: customPipelineVersions.id,
      pipelineId: customPipelineVersions.pipelineId,
      version: customPipelineVersions.version,
      spec: customPipelineVersions.spec,
      createdAt: customPipelineVersions.createdAt,
    })
    .from(customPipelineVersions)
    .where(and(...conditions))
    .orderBy(desc(customPipelineVersions.version))
    .limit(1);
  return rows[0] ?? null;
}

export async function listCustomPipelineVersions(
  db: Database,
  pipelineId: string,
): Promise<CustomPipelineVersionRow[]> {
  return db
    .select({
      id: customPipelineVersions.id,
      pipelineId: customPipelineVersions.pipelineId,
      version: customPipelineVersions.version,
      spec: customPipelineVersions.spec,
      createdAt: customPipelineVersions.createdAt,
    })
    .from(customPipelineVersions)
    .where(eq(customPipelineVersions.pipelineId, pipelineId))
    .orderBy(desc(customPipelineVersions.version));
}

export async function createCustomPipeline(
  db: Database,
  actor: Actor,
  input: {
    projectId: string;
    name: string;
    description?: string;
    spec: Record<string, unknown>;
  },
): Promise<CustomPipelineRow> {
  await assertProjectAccess(db, actor, input.projectId);
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const [head] = await tx
      .insert(customPipelines)
      .values({
        workspaceId: actor.workspaceId,
        projectId: input.projectId,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        status: "active",
        currentVersion: 1,
        createdBy: actor.userId,
      })
      .returning(HEAD_SELECT);
    await tx.insert(customPipelineVersions).values({
      workspaceId: actor.workspaceId,
      pipelineId: head!.id,
      version: 1,
      spec: input.spec,
      createdBy: actor.userId,
    });
    return head!;
  });
}

export async function updateCustomPipeline(
  db: Database,
  actor: Actor,
  input: {
    projectId: string;
    pipelineId: string;
    name?: string;
    description?: string | null;
    status?: "active" | "disabled";
    spec?: Record<string, unknown>;
  },
): Promise<CustomPipelineRow | null> {
  await assertProjectAccess(db, actor, input.projectId);
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const [head] = await tx
      .select(HEAD_SELECT)
      .from(customPipelines)
      .where(and(eq(customPipelines.projectId, input.projectId), eq(customPipelines.id, input.pipelineId)))
      .limit(1)
      .for("update");
    if (!head) return null;

    const patch: Partial<typeof customPipelines.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    if (input.status !== undefined) patch.status = input.status;

    if (input.spec !== undefined) {
      const nextVersion = head.currentVersion + 1;
      patch.currentVersion = nextVersion;
      await tx.insert(customPipelineVersions).values({
        workspaceId: actor.workspaceId,
        pipelineId: head.id,
        version: nextVersion,
        spec: input.spec,
        createdBy: actor.userId,
      });
    }

    const [updated] = await tx
      .update(customPipelines)
      .set(patch)
      .where(eq(customPipelines.id, head.id))
      .returning(HEAD_SELECT);
    return updated ?? null;
  });
}

export async function deleteCustomPipeline(
  db: Database,
  actor: Actor,
  projectId: string,
  pipelineId: string,
): Promise<boolean> {
  await assertProjectAccess(db, actor, projectId);
  const rows = await db
    .delete(customPipelines)
    .where(and(eq(customPipelines.projectId, projectId), eq(customPipelines.id, pipelineId)))
    .returning({ id: customPipelines.id });
  return rows.length > 0;
}
