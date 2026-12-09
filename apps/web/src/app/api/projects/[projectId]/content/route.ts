import { listContentItems } from "@seo/db";
import { getDb, withWorkspace } from "../../../../../lib/db";
import { contentItemView } from "../../../../../lib/content-dto";
import { contentVersionInfoByItem } from "../../../../../lib/content-titles";
import {
  assertContentReferences,
  assertPrimaryUrlDomain,
  contentError,
  contentJson,
  contentProduceBodySchema,
  contentRunRequest,
  invalidBody,
  noStoreResponse,
  requireContentItem,
  requireContentProject,
  requireContentVersion,
} from "../../../../../lib/content-api";
import { POST as enqueueRun } from "../../../runs/route";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

async function GETImpl(request: Request, { params }: Context) {
  const { projectId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return contentJson({ error: "limit должен быть от 1 до 200" }, { status: 400 });
    }
    const items = await withWorkspace(scope.user.workspaceId, async () => {
      const rows = await listContentItems(getDb(), scope.actor, projectId, limit);
      const versionInfo = await contentVersionInfoByItem(getDb(), rows);
      return rows.map((row) => {
        const info = versionInfo.get(row.id);
        return contentItemView(row, info?.title ?? null, info?.geoScore ?? null);
      });
    });
    return contentJson({ items });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

/** Long-running work always enters through the existing frozen pipeline plan. */
async function POSTImpl(request: Request, { params }: Context) {
  const { projectId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const parsed = contentProduceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const { action, ...input } = parsed.data;
    if (input.ownerId && input.ownerId !== scope.user.id && scope.user.role !== "admin") {
      return contentJson({ error: "forbidden" }, { status: 403 });
    }
    assertPrimaryUrlDomain(input.primaryUrl, scope.project.domain);
    await withWorkspace(scope.user.workspaceId, () => assertContentReferences(getDb(), scope.actor, { ...input, projectId }));
    if (input.contentId) {
      const itemScope = await requireContentItem(projectId, input.contentId);
      if (!itemScope) return contentJson({ error: "unauthorized" }, { status: 401 });
      if (itemScope.item.slug !== input.slug) {
        return contentJson({ error: "Slug не совпадает с существующей статьёй" }, { status: 400 });
      }
      if (input.refreshFromVersionId) {
        const versionScope = await requireContentVersion(projectId, itemScope.item.id, input.refreshFromVersionId);
        if (!versionScope) return contentJson({ error: "unauthorized" }, { status: 401 });
      }
      const refreshable = ["published", "rolled_back", "blocked", "rejected", "failed"];
      const allowedStatuses = input.refreshFromVersionId ? refreshable : ["planned", "reserved", "blocked", "rejected", "failed"];
      if (!allowedStatuses.includes(itemScope.item.status)) {
        return contentJson({ error: `Контент нельзя запустить из статуса ${itemScope.item.status}` }, { status: 409 });
      }
    }

    // No client workspaceId/actor/plan is forwarded. /api/runs rebuilds the plan.
    const runRequest = contentRunRequest(request, "/api/runs", {
      kind: action === "plan" || action === "refresh" ? "tool" : "pipeline",
      id: action === "plan" ? "content_plan" : action === "refresh" ? "content_refresh" : "content_produce",
      projectId,
      input: { ...input, projectId },
    });
    return noStoreResponse(await enqueueRun(runRequest));
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/content", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/content", POSTImpl);
