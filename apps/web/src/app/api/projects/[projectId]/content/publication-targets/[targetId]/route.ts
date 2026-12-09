import { getDb, withWorkspace } from "../../../../../../../lib/db";
import { publicationTargetView } from "../../../../../../../lib/content-dto";
import { deleteContentPublicationTarget, updateContentPublicationTarget } from "../../../../../../../lib/content-publication-targets";
import {
  contentError,
  contentJson,
  invalidBody,
  publicationTargetPatchSchema,
  requireContentProject,
} from "../../../../../../../lib/content-api";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; targetId: string }> };

async function PATCHImpl(request: Request, { params }: Context) {
  const { projectId, targetId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const parsed = publicationTargetPatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const target = await withWorkspace(scope.user.workspaceId, () =>
      updateContentPublicationTarget(getDb(), scope.actor, projectId, targetId, parsed.data));
    return contentJson({ target: publicationTargetView(target) });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

async function DELETEImpl(_request: Request, { params }: Context) {
  const { projectId, targetId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const target = await withWorkspace(scope.user.workspaceId, () =>
      deleteContentPublicationTarget(getDb(), scope.actor, projectId, targetId));
    return contentJson({ target: publicationTargetView(target) });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const PATCH = withUiApiError("PATCH /api/projects/[projectId]/content/publication-targets/[targetId]", PATCHImpl);
export const DELETE = withUiApiError("DELETE /api/projects/[projectId]/content/publication-targets/[targetId]", DELETEImpl);
