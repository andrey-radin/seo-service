import { NextResponse } from "next/server";
import { z } from "zod";
import {
  NotFoundError,
  deleteCustomPipeline,
  getCustomPipeline,
  getCustomPipelineVersion,
  listCustomPipelineVersions,
  updateCustomPipeline,
} from "@seo/db";
import { customPipelineSpecSchema } from "@seo/tools";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; pipelineId: string }> };

const patchBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: z.enum(["active", "disabled"]).optional(),
    spec: z.unknown().optional(),
  })
  .strict();

/** Пайплайн: head + текущая spec-версия + история версий. */
async function GETImpl(_request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, pipelineId } = await params;

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      const pipeline = await getCustomPipeline(db, actor, projectId, pipelineId);
      if (!pipeline) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const [version, versions] = await Promise.all([
        getCustomPipelineVersion(db, pipelineId, pipeline.currentVersion),
        listCustomPipelineVersions(db, pipelineId),
      ]);
      return NextResponse.json({
        pipeline,
        spec: version?.spec ?? null,
        version: version?.version ?? null,
        versions: versions.map((v) => ({ version: v.version, createdAt: v.createdAt })),
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

/**
 * Обновить head-поля и/или spec. Новая spec → новая immutable-версия
 * (currentVersion+1); старые runs хранят свою версию в frozen plan.
 */
async function PATCHImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, pipelineId } = await params;

  const body = patchBodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: "invalid", issues: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  let spec: Record<string, unknown> | undefined;
  if (body.data.spec !== undefined) {
    const parsed = customPipelineSpecSchema.safeParse(body.data.spec);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "invalid_spec", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
        { status: 400 },
      );
    }
    spec = parsed.data as unknown as Record<string, unknown>;
  }
  if (
    body.data.name === undefined &&
    body.data.description === undefined &&
    body.data.status === undefined &&
    spec === undefined
  ) {
    return NextResponse.json({ error: "invalid", issues: ["нечего обновлять"] }, { status: 400 });
  }

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      const pipeline = await updateCustomPipeline(db, actor, {
        projectId,
        pipelineId,
        ...(body.data.name !== undefined ? { name: body.data.name } : {}),
        ...(body.data.description !== undefined ? { description: body.data.description } : {}),
        ...(body.data.status !== undefined ? { status: body.data.status } : {}),
        ...(spec !== undefined ? { spec } : {}),
      });
      if (!pipeline) return NextResponse.json({ error: "not_found" }, { status: 404 });
      return NextResponse.json({ pipeline });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

async function DELETEImpl(_request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, pipelineId } = await params;

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      const deleted = await deleteCustomPipeline(db, actor, projectId, pipelineId);
      if (!deleted) return NextResponse.json({ error: "not_found" }, { status: 404 });
      return NextResponse.json({ ok: true });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

export const GET = withUiApiError("GET /api/projects/[projectId]/pipelines/[pipelineId]", GETImpl);
export const PATCH = withUiApiError("PATCH /api/projects/[projectId]/pipelines/[pipelineId]", PATCHImpl);
export const DELETE = withUiApiError("DELETE /api/projects/[projectId]/pipelines/[pipelineId]", DELETEImpl);
