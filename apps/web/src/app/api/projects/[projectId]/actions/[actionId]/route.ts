import { ActionValidationError, updateProjectAction } from "@seo/db";
import { actionPatchSchema, actionView } from "@/lib/actions";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; actionId: string }> };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function PATCHImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId, actionId } = await params;
  const parsed = actionPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json({
      error: "invalid",
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`),
    }, 400);
  }
  try {
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    const action = await withWorkspace(user.workspaceId, () =>
      updateProjectAction(getDb(), actor, projectId, actionId, parsed.data),
    );
    return json({ action: actionView(action) });
  } catch (error) {
    if (error instanceof ActionValidationError) return json({ error: error.message }, 400);
    throw error;
  }
}

export const PATCH = withUiApiError("PATCH /api/projects/[projectId]/actions/[actionId]", PATCHImpl);
