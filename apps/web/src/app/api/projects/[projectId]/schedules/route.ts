import {
  createContentSchedule,
  listContentSchedules,
  listNeuroPromptSets,
  listNeuroPrompts,
  listSemanticPlanningRows,
} from "@seo/db";
import { PipelineInputError } from "@seo/tools";
import { contentScheduleView } from "../../../../../lib/content-dto";
import {
  contentError,
  contentJson,
  invalidBody,
  requireContentProject,
} from "../../../../../lib/content-api";
import {
  buildOperationalScheduleSnapshot,
  monitoringScheduleCron,
  projectScheduleBodySchema,
} from "../../../../../lib/content-schedules";
import { getDb, withWorkspace } from "../../../../../lib/db";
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
      { projectId, includeDisabled: true, kinds: ["monitoring", "neuro_monitoring", "digest_weekly"], limit: 100 },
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
    const parsed = projectScheduleBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);

    const schedule = await withWorkspace(scope.user.workspaceId, async () => {
      const db = getDb();
      const input: Record<string, unknown> = {
        ...parsed.data.input,
        projectId,
        schedule: parsed.data.frequency,
      };
      if (parsed.data.templateId === "digest_weekly" && parsed.data.frequency !== "weekly") {
        return contentJson({ error: "invalid", issues: ["digest_weekly: только еженедельная частота"] }, { status: 400 });
      }
      let keywordSetSize: number | undefined;
      let promptSetSize: number | undefined;
      if (parsed.data.templateId === "monitoring") {
        const region = typeof input.region === "string" ? input.region : scope.project.settings.region?.[0] ?? "213";
        input.region = region;
        const semantics = await listSemanticPlanningRows(db, { projectId, region });
        keywordSetSize = semantics.length;
        input.keywordCount = keywordSetSize;
      } else if (parsed.data.templateId === "neuro_monitoring") {
        const promptSetId = input.promptSetId;
        if (typeof promptSetId !== "string") {
          return contentJson({ error: "invalid", issues: ["promptSetId: обязателен"] }, { status: 400 });
        }
        const sets = await listNeuroPromptSets(db, projectId);
        if (!sets.some((set) => set.id === promptSetId)) {
          return contentJson({ error: "not_found" }, { status: 404 });
        }
        const prompts = await listNeuroPrompts(db, promptSetId, 500);
        if (prompts.length === 0) {
          return contentJson({ error: "invalid", issues: ["promptSetId: набор промптов пуст"] }, { status: 400 });
        }
        promptSetSize = prompts.length;
        input.promptCount = promptSetSize;
      }
      const snapshot = buildOperationalScheduleSnapshot({
        projectId,
        actor: scope.actor,
        templateId: parsed.data.templateId,
        input,
        project: scope.project,
        keywordSetSize,
        promptSetSize,
      });
      return createContentSchedule(db, scope.actor, {
        projectId,
        itemId: null,
        kind: parsed.data.templateId,
        payload: snapshot,
        cron: monitoringScheduleCron(parsed.data.frequency, parsed.data.time),
        timezone: parsed.data.timezone,
        status: parsed.data.status,
      });
    });
    if (schedule instanceof Response) return schedule;
    return contentJson({ schedule: contentScheduleView(schedule) }, { status: 201 });
  } catch (error) {
    if (error instanceof PipelineInputError) {
      return contentJson({ error: "invalid", issues: error.issues }, { status: 400 });
    }
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/schedules", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/schedules", POSTImpl);
