import {
  JobError,
  idempotencyKey,
  resolveLane,
  LaneResolutionError,
  type Lane,
  type LaneContextInput,
} from "@seo/shared";
import { buildPipelinePlan, PipelineInputError, PipelineNotFoundError } from "@seo/tools";
import type { JobHandler, JobContext, HandlerResult } from "./types";

/**
 * pipeline_orchestrator (§6, §15.0): строит план сценария и ставит по ОДНОЙ
 * unit-джобе на шаг через внутренний enqueueUnit.
 *
 * Деньги: резерв создан при enqueueRun на весь план и висит на orchestrator-юните;
 * шаги ставятся с reserveCredits:false, orchestrator финализируется с
 * deferSettlement:true, поэтому каждый шаг сам освобождает/списывает свою часть.
 */

function manifestMethod(manifest: Record<string, unknown>): "cloud" | "browser" | undefined {
  const value = manifest.serpMethod;
  return value === "cloud" || value === "browser" ? value : undefined;
}

function manifestString(manifest: Record<string, unknown>, key: string): string | undefined {
  const value = manifest[key];
  return typeof value === "string" ? value : undefined;
}

function manifestDevice(
  manifest: Record<string, unknown>,
): "desktop" | "mobile" | "tablet" | undefined {
  const value = manifest.device;
  return value === "desktop" || value === "mobile" || value === "tablet" ? value : undefined;
}

function resolveStepLane(
  kind: Parameters<typeof resolveLane>[0],
  laneContext: LaneContextInput,
  method: "cloud" | "browser" | undefined,
): Lane {
  const attempt = (value?: "cloud" | "browser"): Lane =>
    resolveLane(kind, { ...laneContext, method: value });

  try {
    return attempt(laneContext.method ?? method);
  } catch (error) {
    if (error instanceof LaneResolutionError && method && !laneContext.method) {
      return attempt(method);
    }
    throw new JobError(
      "validation",
      `Не удалось определить lane для шага ${kind}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function createPipelineHandler(): JobHandler {
  return {
    id: "pipeline_orchestrator",
    kinds: ["pipeline_orchestrator"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, queue, log } = ctx;
      const templateId = job.payload.templateId;
      if (typeof templateId !== "string" || templateId.length === 0) {
        throw new JobError("validation", "pipeline_orchestrator: payload.templateId is required");
      }

      const run = await queue.getRun(job.runId);
      if (!run) throw new JobError("validation", `run ${job.runId} not found`);
      if (run.status === "cancelled" || run.status === "failed") {
        throw new JobError("cancelled", `run ${job.runId} is ${run.status}`);
      }

      const billing = await queue.getBilling(job.runId);
      if (!billing) throw new JobError("validation", `billing context for run ${job.runId} not found`);

      const method = manifestMethod(run.manifest);

      let plan;
      try {
        plan = buildPipelinePlan(templateId, job.payload.input, {
          projectId: run.projectId,
          region: manifestString(run.manifest, "region"),
          device: manifestDevice(run.manifest),
          method,
        });
      } catch (error) {
        if (error instanceof PipelineNotFoundError || error instanceof PipelineInputError) {
          throw new JobError("validation", error.message);
        }
        throw error;
      }

      const jobIdByUnit = new Map<number, string>();
      const enqueued: Array<{ unitIndex: number; kind: string; jobId: string }> = [];

      for (const step of plan.steps) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "pipeline_orchestrator aborted");
        }
        if (await queue.isCancelRequested(job.id)) {
          throw new JobError("cancelled", "cancel requested between pipeline steps");
        }

        const unit = plan.units[step.unitIndex];
        if (!unit) throw new JobError("validation", `pipeline step ${step.stepId} has no unit`);

        const stepMethod = unit.method ?? method;
        const lane = resolveStepLane(unit.kind, unit.laneContext, stepMethod);
        const dependsOn = (unit.dependsOn ?? [])
          .map((index) => jobIdByUnit.get(index))
          .filter((value): value is string => Boolean(value));

        const jobId = await queue.enqueueUnit({
          runId: job.runId,
          kind: unit.kind,
          lane,
          payload: unit.payload,
          unitIndex: unit.unitIndex,
          dependsOn: dependsOn.length > 0 ? dependsOn : undefined,
          idempotencyKey:
            unit.idempotencyKey ??
            idempotencyKey({ runId: job.runId, kind: unit.kind, unitIndex: unit.unitIndex }),
          method: stepMethod,
          laneContext: { wordstatSource: unit.laneContext?.wordstatSource },
          costEstimate: unit.costEstimate,
          actorUserId: billing.initiatedBy,
          dailyCreditLimit: billing.dailyLimit,
          creditDate: billing.creditDate,
          reserveCredits: false,
        });

        jobIdByUnit.set(step.unitIndex, jobId);
        enqueued.push({ unitIndex: step.unitIndex, kind: unit.kind, jobId });
      }

      log.info("pipeline enqueued", {
        runId: job.runId,
        templateId: plan.templateId,
        steps: enqueued.length,
        creditsTotal: plan.creditsTotal,
      });

      return { completeness: 1, deferSettlement: true };
    },
  };
}
