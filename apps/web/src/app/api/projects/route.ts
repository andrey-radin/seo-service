import { NextResponse } from "next/server";
import { z } from "zod";
import { createProject, ProjectDomainConflictError } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const projectInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  domain: z.string().trim().min(3).max(253),
  settings: z.object({
    region: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    deviceDefault: z.enum(["desktop", "mobile", "tablet"]).optional(),
    renderJs: z.boolean().optional(),
  }).strict().optional(),
}).strict();

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = projectInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const project = await withWorkspace(user.workspaceId, () =>
      createProject(getDb(), actor, parsed.data),
    );
    return NextResponse.json({ project }, { status: 201 });
  } catch (error) {
    if (error instanceof ProjectDomainConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof Error && error.message === "Некорректный домен") {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message === "Укажите домен вида example.ru") {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}

export const POST = withUiApiError("POST /api/projects", POSTImpl);
