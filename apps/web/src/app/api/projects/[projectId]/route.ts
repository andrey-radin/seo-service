import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertProjectAccess,
  NotFoundError,
  ProjectDomainConflictError,
  updateProject,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const projectInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  domain: z.string().trim().min(3).max(253).optional(),
  settings: z.object({
    region: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    deviceDefault: z.enum(["desktop", "mobile", "tablet"]).optional(),
    renderJs: z.boolean().optional(),
  }).strict().optional(),
}).strict().refine((input) => Object.keys(input).length > 0, {
  message: "Нужно передать хотя бы одно поле",
});

type RouteContext = { params: Promise<{ projectId: string }> };

async function PATCHImpl(request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { projectId } = await context.params;
  const parsed = projectInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const project = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      return updateProject(db, actor, projectId, parsed.data);
    });
    if (!project) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ project });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    if (error instanceof ProjectDomainConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof Error && /^(Некорректный домен|Укажите домен вида example.ru)$/.test(error.message)) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}

async function GETImpl(_request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { projectId } = await context.params;
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const project = await withWorkspace(user.workspaceId, () =>
      assertProjectAccess(getDb(), actor, projectId),
    );
    return NextResponse.json({ project });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    throw error;
  }
}

export const PATCH = withUiApiError("PATCH /api/projects/[projectId]", PATCHImpl);
export const GET = withUiApiError("GET /api/projects/[projectId]", GETImpl);
