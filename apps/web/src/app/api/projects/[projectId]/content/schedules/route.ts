import {
  ContentConflictError,
  createContentSchedule,
  getContentItem,
  getContentVersion,
  listContentSchedules,
  listKeywordsBySet,
  NotFoundError,
} from "@seo/db";
import { ToolInputError } from "@seo/tools";
import { contentScheduleView } from "../../../../../../lib/content-dto";
import { getUsableContentPublicationTarget } from "../../../../../../lib/content-publication-targets";
import {
  assertContentReferences,
  assertPrimaryUrlDomain,
  assertReleaseRecords,
  assertReleaseVersion,
  contentError,
  contentJson,
  invalidBody,
  requireContentProject,
} from "../../../../../../lib/content-api";
import { getDb, withWorkspace } from "../../../../../../lib/db";
import {
  buildContentScheduleSnapshot,
  contentScheduleBodySchema,
  scheduleKindForTool,
} from "../../../../../../lib/content-schedules";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

async function GETImpl(_request: Request, { params }: Context) {
  const { projectId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const schedules = await withWorkspace(scope.user.workspaceId, () => listContentSchedules(
      getDb(),
      scope.actor,
      { projectId, includeDisabled: true, kinds: ["content_produce", "content_release"], limit: 100 },
    ));
    return contentJson({ schedules: schedules.map(contentScheduleView) });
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
    const parsed = contentScheduleBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);

    const candidate = { ...parsed.data.input, projectId };
    let snapshot = buildContentScheduleSnapshot({
      projectId,
      actor: scope.actor,
      toolId: parsed.data.toolId,
      input: candidate,
      project: scope.project,
    });
    const input = snapshot.run.manifest.inputParams;
    if (!input) throw new Error("Content schedule snapshot is missing inputParams");
    if (typeof input.ownerId === "string" && input.ownerId !== scope.user.id && scope.user.role !== "admin") {
      return contentJson({ error: "forbidden" }, { status: 403 });
    }
    const schedule = await withWorkspace(scope.user.workspaceId, async () => {
      const db = getDb();
      await assertContentReferences(db, scope.actor, {
        projectId,
        ...(typeof input.ownerId === "string" ? { ownerId: input.ownerId } : {}),
        ...(typeof input.keywordSetId === "string" ? { keywordSetId: input.keywordSetId } : {}),
        ...(typeof input.clusterId === "string" ? { clusterId: input.clusterId } : {}),
      });
      if (typeof input.primaryUrl === "string") assertPrimaryUrlDomain(input.primaryUrl, scope.project.domain);

      if (typeof input.contentId === "string") {
        const item = await getContentItem(db, scope.actor, input.contentId);
        if (item.projectId !== projectId) throw new NotFoundError("Content item not found");
        if (parsed.data.toolId === "content_refresh") {
          if (!["published", "rolled_back", "blocked", "rejected", "failed"].includes(item.status)) {
            throw new ContentConflictError("Обновление доступно только для опубликованного или отклонённого материала");
          }
          if (typeof input.slug !== "string" || item.slug !== input.slug) {
            throw new ContentConflictError("Slug обновления не совпадает с текущим материалом");
          }
          if (typeof input.refreshFromVersionId === "string") {
            await getContentVersion(db, input.contentId, input.refreshFromVersionId);
          }
        }
      }
      if (parsed.data.toolId === "content_release") {
        if (
          typeof input.versionId !== "string"
          || typeof input.targetId !== "string"
          || typeof input.contentId !== "string"
          || (input.operation !== "publish" && input.operation !== "rollback")
        ) {
          throw new ToolInputError(parsed.data.toolId, ["Release input is incomplete"]);
        }
        const item = await getContentItem(db, scope.actor, input.contentId);
        if (item.projectId !== projectId) throw new NotFoundError("Content item not found");
        const version = await getContentVersion(db, input.contentId, input.versionId);
        if (input.operation === "publish") {
          if (item.status !== "approved" || item.draftVersionId !== version.id) {
            throw new ContentConflictError("Публикация доступна только для согласованной текущей версии");
          }
        } else if (item.status !== "published" || !item.liveVersionId || item.liveVersionId === version.id) {
          throw new ContentConflictError("Откат доступен только на ранее опубликованную версию");
        }
        assertReleaseVersion(version, item);
        await assertReleaseRecords(db, scope.actor, {
          itemId: input.contentId,
          versionId: input.versionId,
          targetId: input.targetId,
          operation: input.operation,
        });
        await getUsableContentPublicationTarget(db, scope.actor, projectId, input.targetId);
      }

      if (typeof input.keywordSetId === "string") {
        const keywords = await listKeywordsBySet(db, input.keywordSetId, projectId);
        snapshot = buildContentScheduleSnapshot({
          projectId,
          actor: scope.actor,
          toolId: parsed.data.toolId,
          input: candidate,
          project: scope.project,
          keywordSetSize: keywords.length,
        });
      }

      return createContentSchedule(db, scope.actor, {
        projectId,
        itemId: typeof input.contentId === "string" ? input.contentId : null,
        kind: scheduleKindForTool(parsed.data.toolId),
        payload: { ...snapshot },
        cron: parsed.data.cron,
        timezone: parsed.data.timezone,
        status: parsed.data.status,
      });
    });
    return contentJson({ schedule: contentScheduleView(schedule) }, { status: 201 });
  } catch (error) {
    if (error instanceof ToolInputError) {
      return contentJson({ error: "invalid", issues: error.issues }, { status: 400 });
    }
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/content/schedules", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/content/schedules", POSTImpl);
