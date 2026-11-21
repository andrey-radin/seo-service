import { NextResponse } from "next/server";
import {
  AcceptanceRequiredError,
  CreditsExhaustedError,
  EnqueueValidationError,
  NotFoundError,
  assertProjectAccess,
  enqueueRun,
  listKeywordsBySet,
  listNeuroPrompts,
} from "@seo/db";
import {
  PipelineInputError,
  PipelineNotFoundError,
  ToolInputError,
  ToolNotFoundError,
  buildPipelineUnits,
  buildToolUnits,
  pipelineToolId,
  type ToolBuildContext,
} from "@seo/tools";
import { hasCloudSearchKey, hasCloudWordstatKey, type UnitSpecInput } from "@seo/shared";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { dailyCreditLimitFor } from "@/lib/credits";

export const dynamic = "force-dynamic";

/**
 * Постановка запуска из UI (§14, §15.0): та же `enqueueRun`, что у API/скриптов —
 * со сметой, резервом кредитов, проверкой доступа и согласий (§25).
 */

interface RunBody {
  kind?: unknown;
  id?: unknown;
  projectId?: unknown;
  input?: unknown;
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

  let plan: { units: UnitSpecInput[] };
  try {
    plan =
      targetKind === "tool"
        ? buildToolUnits(targetId, input, buildCtx)
        : buildPipelineUnits(targetId, input, buildCtx);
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
        manifest: { inputParams: input },
        units: plan.units,
        ...(method ? { method } : {}),
      },
      {
        dailyCreditLimit: await dailyCreditLimitFor(db, user.id),
        cloudSearchAvailable: hasCloudSearchKey(env),
        cloudWordstatAvailable: hasCloudWordstatKey(env),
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
    if (error instanceof AcceptanceRequiredError) {
      return NextResponse.json(
        {
          error: "Требуется принятие рисков",
          missingAcceptances: error.kinds,
        },
        { status: 409 },
      );
    }
    if (error instanceof CreditsExhaustedError) {
      return NextResponse.json({ error: error.message }, { status: 402 });
    }
    if (error instanceof EnqueueValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
