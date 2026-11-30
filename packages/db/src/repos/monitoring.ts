import { and, desc, eq } from "drizzle-orm";
import { currentWorkspaceId, type Database } from "../client";
import { projectSnapshots, projects, runs } from "../schema/index";
import { assertProjectAccess, NotFoundError, type Actor } from "./access";

export type ProjectSnapshotKind = "manual" | "scheduled" | "update";
export type ProjectSnapshotRow = typeof projectSnapshots.$inferSelect;

export interface CreateProjectSnapshotInput {
  projectId: string;
  /** PostgreSQL date, YYYY-MM-DD. */
  date: string;
  label: string;
  kind: ProjectSnapshotKind;
  data: Record<string, unknown>;
  runId?: string | null;
}

export interface ListProjectSnapshotsOptions {
  limit?: number;
}

function assertActorScope(actor: Actor): void {
  if (currentWorkspaceId() !== actor.workspaceId) {
    throw new Error("Monitoring operation workspace does not match actor workspace");
  }
}

function normalizeLabel(value: string): string {
  const label = value.trim();
  if (!label) throw new Error("Snapshot label is required");
  return label;
}

function assertSnapshotDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Snapshot date must use YYYY-MM-DD");
}

export async function saveRunAuditSnapshot(
  db: Database,
  input: { runId: string; projectId: string; data: Record<string, unknown> },
): Promise<ProjectSnapshotRow> {
  const workspaceId = currentWorkspaceId();
  if (!workspaceId) throw new Error("Audit snapshot requires workspace scope");
  const [run] = await db.select({
    id: runs.id,
    initiatedBy: runs.initiatedBy,
    createdAt: runs.createdAt,
  }).from(runs)
    .innerJoin(projects, eq(runs.projectId, projects.id))
    .where(and(
      eq(runs.id, input.runId),
      eq(runs.projectId, input.projectId),
      eq(projects.workspaceId, workspaceId),
    )).limit(1);
  if (!run) throw new NotFoundError("Run not found");
  const inserted = await db.insert(projectSnapshots).values({
    projectId: input.projectId,
    date: run.createdAt.toISOString().slice(0, 10),
    label: "Audit snapshot",
    kind: "scheduled",
    data: input.data,
    runId: input.runId,
    createdBy: run.initiatedBy,
  }).returning();
  const snapshot = inserted[0];
  if (!snapshot) throw new Error("Snapshot insert returned no row");
  return snapshot;
}

export async function listRunAuditSnapshots(
  db: Database,
  projectId: string,
  limit = 10,
): Promise<ProjectSnapshotRow[]> {
  const workspaceId = currentWorkspaceId();
  if (!workspaceId) throw new Error("Audit snapshot read requires workspace scope");
  return db.select({
    id: projectSnapshots.id,
    projectId: projectSnapshots.projectId,
    date: projectSnapshots.date,
    label: projectSnapshots.label,
    kind: projectSnapshots.kind,
    data: projectSnapshots.data,
    runId: projectSnapshots.runId,
    createdBy: projectSnapshots.createdBy,
    createdAt: projectSnapshots.createdAt,
  }).from(projectSnapshots)
    .innerJoin(projects, eq(projectSnapshots.projectId, projects.id))
    .where(and(
      eq(projectSnapshots.projectId, projectId),
      eq(projects.workspaceId, workspaceId),
      eq(projectSnapshots.label, "Audit snapshot"),
    ))
    .orderBy(desc(projectSnapshots.createdAt), desc(projectSnapshots.id))
    .limit(Math.max(1, Math.min(100, Math.floor(limit))));
}

export async function createProjectSnapshot(
  db: Database,
  actor: Actor,
  input: CreateProjectSnapshotInput,
): Promise<ProjectSnapshotRow> {
  assertActorScope(actor);
  const label = normalizeLabel(input.label);
  assertSnapshotDate(input.date);
  await assertProjectAccess(db, actor, input.projectId);

  if (input.runId) {
    const ownedRuns = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.id, input.runId), eq(runs.projectId, input.projectId)))
      .limit(1);
    if (!ownedRuns[0]) throw new NotFoundError("Run not found");
  }

  const inserted = await db
    .insert(projectSnapshots)
    .values({
      projectId: input.projectId,
      date: input.date,
      label,
      kind: input.kind,
      data: input.data,
      runId: input.runId ?? null,
      createdBy: actor.userId,
    })
    .returning();
  const snapshot = inserted[0];
  if (!snapshot) throw new Error("Snapshot insert returned no row");
  return snapshot;
}

export async function listProjectSnapshots(
  db: Database,
  actor: Actor,
  projectId: string,
  options: ListProjectSnapshotsOptions = {},
): Promise<ProjectSnapshotRow[]> {
  assertActorScope(actor);
  await assertProjectAccess(db, actor, projectId);

  const conditions = [
    eq(projectSnapshots.projectId, projectId),
    eq(projects.workspaceId, actor.workspaceId),
  ];
  if (actor.role !== "admin") conditions.push(eq(projects.ownerId, actor.userId));
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 50)));

  return db
    .select({
      id: projectSnapshots.id,
      projectId: projectSnapshots.projectId,
      date: projectSnapshots.date,
      label: projectSnapshots.label,
      kind: projectSnapshots.kind,
      data: projectSnapshots.data,
      runId: projectSnapshots.runId,
      createdBy: projectSnapshots.createdBy,
      createdAt: projectSnapshots.createdAt,
    })
    .from(projectSnapshots)
    .innerJoin(projects, eq(projectSnapshots.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(desc(projectSnapshots.date), desc(projectSnapshots.createdAt), desc(projectSnapshots.id))
    .limit(limit);
}
