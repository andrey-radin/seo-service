import { assertProjectAccess, NotFoundError } from "@seo/db";
import { computeSeoForecast } from "@seo/core";
import { forecastRequestSchema } from "@/lib/forecast";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function POSTImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId } = await params;
  const parsed = forecastRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json({
      error: "invalid",
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`),
    }, 400);
  }
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    await withWorkspace(user.workspaceId, () => assertProjectAccess(getDb(), actor, projectId));
    return json({ forecast: computeSeoForecast(parsed.data) });
  } catch (error) {
    if (error instanceof NotFoundError) return json({ error: "not_found" }, 404);
    throw error;
  }
}

export const POST = withUiApiError("POST /api/projects/[projectId]/forecast", POSTImpl);
