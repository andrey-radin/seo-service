import { NextResponse } from "next/server";
import {
  CreditsExhaustedError,
  EnqueueValidationError,
  NotFoundError,
  assertProjectAccess,
  enqueueRun,
  listKeywordsBySet,
  listNeuroPrompts,
  listUserRecentRuns,
} from "@seo/db";
import {
  PipelineInputError,
  PipelineNotFoundError,
  ToolInputError,
  ToolNotFoundError,
  buildPipelinePlan,
  buildToolUnits,
  pipelineToolId,
  type PipelinePlan,
  type ToolBuildContext,
} from "@seo/tools";
import { hasBrowserSerp, hasCloudSearchKey, hasCloudWordstatKey, type UnitSpecInput } from "@seo/shared";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { dailyCreditLimitFor } from "@/lib/credits";
import { isDatabaseSchemaError } from "@/lib/db-errors";
import { uiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * Постановка запуска из UI (§14, §15.0): та же `enqueueRun`, что у API/скриптов —
 * со сметой, резервом кредитов и проверкой доступа к проекту.
 */

interface RunBody {
  kind?: unknown;
  id?: unknown;
  projectId?: unknown;
  input?: unknown;
}

/** JSON-список последних прогонов пользователя — для UI и внешних интеграций. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const runs = await withWorkspace(user.workspaceId, () =>
      listUserRecentRuns(getDb(), user.id, 50),
    );
    return NextResponse.json({ runs });
  } catch (error) {
    return uiApiError(error, { route: "GET /api/runs", request });
  }
}

function badRequest(error: string, issues: string[] = []) {
  return NextResponse.json({ error, issues }, { status: 400 });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as RunBody | null;
  const targetKind = body?.kind;
  const targetId = body?.id;
  if (targetKind !== "tool" && targetKind !== "pipeline") {
    return badRequest("kind должен быть tool или pipeline");
  }
  if (typeof targetId !== "string" || targetId.length === 0) {
    return badRequest("id инструмента или сценария обязателен");
  }
  const input =
    typeof body?.input === "object" && body.input !== null
      ? (body.input as Record<string, unknown>)
      : {};
  const projectId = typeof body?.projectId === "string" && body.projectId ? body.projectId : null;

  try {
  return await withWorkspace(user.workspaceId, async () => {
  const db = getDb();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  let region: string | undefined;
  let device: "desktop" | "mobile" | "tablet" | undefined;
  if (projectId) {
    try {
      const project = await assertProjectAccess(db, actor, projectId);
      region = project.settings.region?.[0];
      device = project.settings.deviceDefault;
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  }

  // Сметы некоторых инструментов зависят от размера набора (§15.0).
  const keywordSetId = typeof input.keywordSetId === "string" ? input.keywordSetId : undefined;
  const promptSetId = typeof input.promptSetId === "string" ? input.promptSetId : undefined;
  const keywordSetSize =
    keywordSetId && projectId
      ? (await listKeywordsBySet(db, keywordSetId, projectId)).length
      : undefined;
  const promptSetSize = promptSetId
    ? (await listNeuroPrompts(db, promptSetId, 20)).length
    : undefined;

  const rawMethod = input.method;
  const method = rawMethod === "cloud" || rawMethod === "browser" ? rawMethod : undefined;
  const buildCtx: ToolBuildContext = {
    projectId,
    ...(region ? { region } : {}),
    ...(device ? { device } : {}),
    ...(method ? { method } : {}),
    ...(keywordSetSize === undefined ? {} : { keywordSetSize }),
    ...(promptSetSize === undefined ? {} : { promptSetSize }),
  };

  let plan: PipelinePlan | { units: UnitSpecInput[] };
  try {
    plan =
      targetKind === "tool"
        ? buildToolUnits(targetId, input, buildCtx)
        : buildPipelinePlan(targetId, input, buildCtx);
  } catch (error) {
    if (error instanceof ToolInputError || error instanceof PipelineInputError) {
      return badRequest("Входные данные не прошли валидацию", error.issues);
    }
    if (error instanceof ToolNotFoundError || error instanceof PipelineNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof Error) return badRequest(error.message);
    throw error;
  }

  const env = serverEnv();
  try {
    const enqueued = await enqueueRun(
      db,
      actor,
      {
        kind: targetKind,
        toolId: targetKind === "tool" ? targetId : pipelineToolId(targetId),
        ...(projectId ? { projectId } : {}),
        initiatedBy: user.id,
        manifest: {
          inputParams: input,
          ...(targetKind === "pipeline" ? { pipelinePlan: plan } : {}),
        },
        units: plan.units,
        ...(method ? { method } : {}),
      },
      {
        dailyCreditLimit: await dailyCreditLimitFor(db, user.id),
        cloudSearchAvailable: hasCloudSearchKey(env),
        cloudWordstatAvailable: hasCloudWordstatKey(env),
        // GAP-02: browser SERP доступен, когда включён capability-флаг (Chrome на машине владельца).
        browserSerpAvailable: hasBrowserSerp(env),
        adminCreditOverride: user.role === "admin",
      },
    );
    return NextResponse.json(
      {
        runId: enqueued.runId,
        unitCount: enqueued.unitCount,
        creditsReserved: enqueued.creditsReserved,
        degradations: enqueued.degradations,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof CreditsExhaustedError) {
      return NextResponse.json({ error: error.message }, { status: 402 });
    }
    if (error instanceof EnqueueValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (isDatabaseSchemaError(error)) {
      return NextResponse.json(
        { error: "База данных требует обновления: примените миграции проекта и перезапустите worker.", issues: [] },
        { status: 503 },
      );
    }
    throw error;
  }
  });
  } catch (error) {
    return uiApiError(error, { route: "POST /api/runs", request });
  }
}
