import { NextResponse } from "next/server";
import { z } from "zod";
import {
  NotFoundError,
  assertProjectAccess,
  createCustomPipeline,
  listCustomPipelines,
} from "@seo/db";
import { customPipelineSpecSchema } from "@seo/tools";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

const createBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    spec: z.unknown(),
  })
  .strict();

/** Список пользовательских пайплайнов проекта (спека pipeline-formalization). */
async function GETImpl(_request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await params;

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      await assertProjectAccess(db, actor, projectId);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
    const pipelines = await listCustomPipelines(db, projectId);
    return NextResponse.json({ pipelines });
  });
}

/** Создать пайплайн: spec валидируется zod-схемой до записи (версия 1). */
async function POSTImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await params;

  const body = createBodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: "invalid", issues: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  const spec = customPipelineSpecSchema.safeParse(body.data.spec);
  if (!spec.success) {
    return NextResponse.json(
      { error: "invalid_spec", issues: spec.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      const pipeline = await createCustomPipeline(db, actor, {
        projectId,
        name: body.data.name,
        description: body.data.description,
        spec: spec.data as unknown as Record<string, unknown>,
      });
      return NextResponse.json({ pipeline }, { status: 201 });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

export const GET = withUiApiError("GET /api/projects/[projectId]/pipelines", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/pipelines", POSTImpl);
