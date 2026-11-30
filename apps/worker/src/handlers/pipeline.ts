import {
  JobError,
  frozenPipelinePlanSchema,
  type FrozenPipelinePlan,
} from "@seo/shared";
import type { JobHandler, JobContext, HandlerResult } from "./types";

/**
 * pipeline_orchestrator (§6, §15.0): потребляет неизменяемый план и ставит все
 * unit-джобы одной транзакцией через enqueuePipelinePlan.
 *
 * Деньги: резерв создан при enqueueRun на весь план и висит на orchestrator-юните;
 * шаги не резервируют кредиты повторно, а каждый гасит свою часть при финализации.
 */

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

      const rawPlan = job.payload.plan ?? run.manifest.pipelinePlan;
      const parsedPlan = frozenPipelinePlanSchema.safeParse(rawPlan);
      if (!parsedPlan.success) {
        throw new JobError(
          "validation",
          `pipeline_orchestrator: payload.plan или manifest.pipelinePlan обязателен: ${parsedPlan.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        );
      }
      const plan: FrozenPipelinePlan = parsedPlan.data;
      if (plan.templateId !== templateId) {
        throw new JobError("validation", "pipeline_orchestrator: templateId не совпадает с frozen plan");
      }
      if (plan.context.projectId !== run.projectId) {
        throw new JobError("validation", "pipeline_orchestrator: проект не совпадает с frozen plan");
      }

      if (ctx.signal.aborted) {
        throw new JobError("cancelled", "pipeline_orchestrator aborted");
      }
      if (await queue.isCancelRequested(job.id)) {
        throw new JobError("cancelled", "cancel requested before pipeline enqueue");
      }

      const enqueued = await queue.enqueuePlan({ runId: job.runId, plan });

      log.info("pipeline enqueued", {
        runId: job.runId,
        templateId: plan.templateId,
        steps: enqueued.length,
        creditsTotal: plan.creditsTotal,
      });

      return { completeness: 1 };
    },
  };
}
