import { getContentDetail, listPublications } from "@seo/db";
import { getDb, withWorkspace } from "../../../../../../lib/db";
import { contentDetailView } from "../../../../../../lib/content-dto";
import { listContentCredentialChoices, listContentPublicationTargets } from "../../../../../../lib/content-publication-targets";
import { contentError, contentJson, requireContentItem } from "../../../../../../lib/content-api";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; contentId: string }> };

async function GETImpl(_request: Request, { params }: Context) {
  const { projectId, contentId } = await params;
  try {
    const scope = await requireContentItem(projectId, contentId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const view = await withWorkspace(scope.user.workspaceId, async () => {
      const db = getDb();
      const content = await getContentDetail(db, scope.actor, contentId);
      const publications = await listPublications(db, { itemId: contentId, limit: 100 });
      const targets = await listContentPublicationTargets(db, scope.actor, projectId);
      const credentials = await listContentCredentialChoices(db, scope.actor, projectId);
      return contentDetailView({ content, publications, targets, credentials });
    });
    return contentJson(view);
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/content/[contentId]", GETImpl);
