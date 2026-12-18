import { getDb, withWorkspace } from "../../../../../../../lib/db";
import { getUsableContentPublicationTarget } from "../../../../../../../lib/content-publication-targets";
import {
  assertReleaseRecords,
  assertReleaseVersion,
  contentError,
  contentJson,
  contentReleaseBodySchema,
  contentRunRequest,
  invalidBody,
  noStoreResponse,
  requireContentVersion,
} from "../../../../../../../lib/content-api";
import { POST as enqueueRun } from "../../../../../runs/route";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; contentId: string }> };

async function POSTImpl(request: Request, { params }: Context) {
  const { projectId, contentId } = await params;
  try {
    const parsed = contentReleaseBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const scope = await requireContentVersion(projectId, contentId, parsed.data.versionId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    await withWorkspace(scope.user.workspaceId, () =>
      getUsableContentPublicationTarget(getDb(), scope.actor, projectId, parsed.data.targetId));

    if (parsed.data.operation === "publish") {
      if (scope.item.status !== "approved" || scope.item.draftVersionId !== scope.version.id) {
        return contentJson({ error: "Опубликовать можно только точную утверждённую версию" }, { status: 409 });
      }
    } else if (scope.item.status !== "published" || !scope.item.liveVersionId || scope.item.liveVersionId === scope.version.id) {
      return contentJson({ error: "Для отката нужна опубликованная статья и другая предыдущая версия" }, { status: 409 });
    }
    assertReleaseVersion(scope.version, scope.item);
    await withWorkspace(scope.user.workspaceId, () => assertReleaseRecords(getDb(), scope.actor, {
      itemId: contentId,
      versionId: parsed.data.versionId,
      targetId: parsed.data.targetId,
      operation: parsed.data.operation,
    }));

    // The worker independently checks approval and creates an idempotent publication.
    const runRequest = contentRunRequest(request, "/api/runs", {
      kind: "pipeline",
      id: "content_release",
      projectId,
      input: {
        contentId,
        versionId: parsed.data.versionId,
        targetId: parsed.data.targetId,
        operation: parsed.data.operation,
      },
    });
    return noStoreResponse(await enqueueRun(runRequest));
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const POST = withUiApiError("POST /api/projects/[projectId]/content/[contentId]/release", POSTImpl);
