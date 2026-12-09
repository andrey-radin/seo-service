import { NextResponse } from "next/server";
import { z } from "zod";
import {
  CreditsExhaustedError,
  EnqueueValidationError,
  NotFoundError,
  assertProjectAccess,
  enqueueRun,
  getCustomPipeline,
  getCustomPipelineVersion,
} from "@seo/db";
import {
  CustomPipelineSpecError,
  buildCustomPipelinePlan,
  type ToolBuildContext,
} from "@seo/tools";
import { hasBrowserSerp, hasCloudSearchKey, hasCloudWordstatKey } from "@seo/shared";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { dailyCreditLimitFor } from "@/lib/credits";
import { isDatabaseSchemaError } from "@/lib/db-errors";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; pipelineId: string }> };

const runBodySchema = z
  .object({
    version: z.number().int().min(1).optional(),
    input: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

/**
 * Запуск пользовательского пайплайна (спека pipeline-formalization).
 * Spec → frozen plan → обычный tool-run с единственным pipeline_orchestrator
 * unit: дальше исполняет штатный orchestrator (units, dependsOn, кредиты).
 */
async function POSTImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, pipelineId } = await params;

  const body = runBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!body.success) {
    return NextResponse.json(
      { error: "invalid", issues: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

    let project;
    try {
      project = await assertProjectAccess(db, actor, projectId);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }

    const pipeline = await getCustomPipeline(db, actor, projectId, pipelineId);
    if (!pipeline || pipeline.status !== "active") {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const version = body.data.version ?? pipeline.currentVersion;
    const specRow = await getCustomPipelineVersion(db, pipelineId, version);
    if (!specRow) {
      return NextResponse.json({ error: "not_found", message: "Версия пайплайна не найдена" }, { status: 404 });
    }

    const method =
      body.data.input.method === "cloud" || body.data.input.method === "browser"
        ? body.data.input.method
        : undefined;
    const buildCtx: ToolBuildContext = {
      projectId,
      ...(project.settings.region?.[0] ? { region: project.settings.region[0] } : {}),
      ...(project.settings.deviceDefault ? { device: project.settings.deviceDefault } : {}),
      ...(method ? { method } : {}),
    };

    let plan;
    try {
      plan = buildCustomPipelinePlan({
        spec: specRow.spec,
        pipelineId: pipeline.id,
        name: pipeline.name,
        version: specRow.version,
        input: { ...body.data.input, projectId },
        ctx: buildCtx,
        project: { id: project.id, name: project.name, domain: project.domain },
      });
    } catch (error) {
      if (error instanceof CustomPipelineSpecError) {
        return NextResponse.json({ error: "invalid_spec", issues: error.issues }, { status: 400 });
      }
      throw error;
    }

    const env = serverEnv();
    try {
      const enqueued = await enqueueRun(
        db,
        actor,
        {
          kind: "tool",
          toolId: "custom_pipeline",
          projectId,
          initiatedBy: user.id,
          manifest: {
            inputParams: body.data.input,
            customPipeline: { pipelineId: pipeline.id, version: specRow.version },
          },
          units: [
            {
              kind: "pipeline_orchestrator",
              payload: { templateId: plan.templateId, input: plan.input, plan },
              laneContext: {},
              costEstimate: plan.creditsTotal,
              costUsdEstimate: plan.costUsdTotal,
            },
          ],
          ...(method ? { method } : {}),
        },
        {
          dailyCreditLimit: await dailyCreditLimitFor(db, user.id),
          cloudSearchAvailable: hasCloudSearchKey(env),
          cloudWordstatAvailable: hasCloudWordstatKey(env),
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
          pipelineVersion: specRow.version,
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
}

export const POST = withUiApiError("POST /api/projects/[projectId]/pipelines/[pipelineId]/run", POSTImpl);
