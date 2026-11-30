import { currentWorkspaceId } from "@seo/db";
import { JobError, uuidSchema } from "@seo/shared";
import { z } from "zod";
import type { ContentRunContext, ContentStore } from "./content-store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

const advisePayloadSchema = z.object({
  workspaceId: uuidSchema,
  projectId: uuidSchema,
}).strict();

export interface StrategyAdvisorContext extends ContentRunContext {
  workspaceId: string;
  now: Date;
}

export interface StrategyAdvisorResult {
  projectId: string;
  created: number;
  updated: number;
  unchanged: number;
}

/**
 * The advisor may read evidence and persist strategy_recommendations only.
 * It must not create runs/units, reserve credits, publish content, or change a
 * human-controlled recommendation status.
 */
export interface StrategyAdvisorPort {
  advise(context: StrategyAdvisorContext): Promise<StrategyAdvisorResult>;
}

export interface StrategyAdvisorHandlerDeps {
  contentStore: ContentStore;
  advisor: StrategyAdvisorPort;
  now?: () => Date;
}

export function createStrategyAdvisorHandler(deps: StrategyAdvisorHandlerDeps): JobHandler {
  return {
    id: "strategy_advisor",
    kinds: ["strategy_advise"],
    async handle(ctx: JobContext): Promise<HandlerResult> {
      const parsed = advisePayloadSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", "strategy_advise: strict payload { workspaceId, projectId } required");
      }
      const { workspaceId, projectId } = parsed.data;
      if (ctx.job.lane !== "service") throw new JobError("validation", "strategy_advise requires service lane");
      if (currentWorkspaceId() !== workspaceId || await ctx.queue.getWorkspaceId(ctx.job.runId) !== workspaceId) {
        throw new JobError("no_rights", "strategy_advise workspace does not match broker/tenant scope");
      }
      if (ctx.signal.aborted || await ctx.queue.isCancelRequested(ctx.job.id)) {
        throw new JobError("cancelled", "strategy_advise cancelled");
      }

      const result = await deps.contentStore.withRun(ctx.job.runId, async (context) => {
        if (context.actor.workspaceId !== workspaceId || context.projectId !== projectId) {
          throw new JobError("no_rights", "strategy_advise run belongs to another workspace/project");
        }
        const advised = await deps.advisor.advise({
          ...context,
          workspaceId,
          now: (deps.now ?? (() => new Date()))(),
        });
        if (advised.projectId !== projectId) {
          throw new JobError("validation", "strategy advisor returned another project");
        }
        return advised;
      });
      ctx.log.info("strategy recommendations reconciled", { ...result });
      return { completeness: 1 };
    },
  };
}
