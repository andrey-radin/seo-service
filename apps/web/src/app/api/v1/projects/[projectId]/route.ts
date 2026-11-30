import { NextResponse } from "next/server";
import { ForbiddenError, NotFoundError, getApiProject } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { apiErrorResponse, authenticateApiRequest } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/** §26 (F6): один проект. Чужой/несуществующий — одинаковый 404. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.response;

  const { projectId } = await params;

  try {
    const project = await withWorkspace(auth.actor.workspaceId, () =>
      getApiProject(getDb(), auth.actor, projectId),
    );
    if (!project) {
      return apiErrorResponse("not_found", 404, "Проект не найден.", auth.headers);
    }
    return NextResponse.json({ data: project }, { headers: auth.headers });
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) {
      return apiErrorResponse("not_found", 404, "Проект не найден.", auth.headers);
    }
    throw error;
  }
}
