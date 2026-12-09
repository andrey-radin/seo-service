import { getDb, withWorkspace } from "../../../../../../lib/db";
import { credentialChoiceView, publicationTargetView } from "../../../../../../lib/content-dto";
import {
  createContentPublicationTarget,
  listContentCredentialChoices,
  listContentPublicationTargets,
} from "../../../../../../lib/content-publication-targets";
import {
  contentError,
  contentJson,
  invalidBody,
  publicationTargetBodySchema,
  requireContentProject,
} from "../../../../../../lib/content-api";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

async function GETImpl(_request: Request, { params }: Context) {
  const { projectId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const result = await withWorkspace(scope.user.workspaceId, async () => {
      const db = getDb();
      const targets = await listContentPublicationTargets(db, scope.actor, projectId);
      const credentials = await listContentCredentialChoices(db, scope.actor, projectId);
      return { targets: targets.map(publicationTargetView), credentials: credentials.map(credentialChoiceView) };
    });
    return contentJson(result);
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

async function POSTImpl(request: Request, { params }: Context) {
  const { projectId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const parsed = publicationTargetBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const target = await withWorkspace(scope.user.workspaceId, () =>
      createContentPublicationTarget(getDb(), scope.actor, projectId, parsed.data));
    return contentJson({ target: publicationTargetView(target) }, { status: 201 });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/content/publication-targets", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/content/publication-targets", POSTImpl);
