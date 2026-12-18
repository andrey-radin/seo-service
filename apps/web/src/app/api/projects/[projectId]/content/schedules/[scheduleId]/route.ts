import { getContentSchedule, updateContentSchedule } from "@seo/db";
import { contentScheduleView } from "../../../../../../../lib/content-dto";
import {
  contentError,
  contentJson,
  invalidBody,
  requireContentProject,
} from "../../../../../../../lib/content-api";
import { getDb, withWorkspace } from "../../../../../../../lib/db";
import { contentSchedulePatchSchema } from "../../../../../../../lib/content-schedules";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; scheduleId: string }> };

async function PATCHImpl(request: Request, { params }: Context) {
  const { projectId, scheduleId } = await params;
  try {
    const scope = await requireContentProject(projectId);
    if (!scope) return contentJson({ error: "unauthorized" }, { status: 401 });
    const parsed = contentSchedulePatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalidBody(parsed.error);
    const schedule = await withWorkspace(scope.user.workspaceId, async () => {
      const db = getDb();
      await getContentSchedule(db, scope.actor, scheduleId, projectId);
      return updateContentSchedule(db, scope.actor, scheduleId, parsed.data);
    });
    return contentJson({ schedule: contentScheduleView(schedule) });
  } catch (error) {
    const response = contentError(error);
    if (response) return response;
    throw error;
  }
}

export const PATCH = withUiApiError("PATCH /api/projects/[projectId]/content/schedules/[scheduleId]", PATCHImpl);
