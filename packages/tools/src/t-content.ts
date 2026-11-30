import {
  contentProduceInputSchema,
  contentReleaseInputSchema,
} from "@seo/content";
import { buildPipelinePlan, getPipeline } from "./pipelines";
import { defineTool, ToolInputError, type ToolBuildContext, type ToolUnitDraft } from "./types";

/**
 * Карточки контентного lifecycle. Производство и refresh используют один и тот
 * же frozen pipeline; отдельного генератора/очереди для refresh нет.
 *
 * `content_plan` — реальный handler сохранения immutable plan-версии.
 * `content_produce`/`content_refresh`/`content_release` — один orchestrator-unit
 * с уже замороженным планом и общей сметой, как остальные pipeline-обёртки.
 */

const CONTENT_PRODUCE_SPEC_ID = getPipeline("content_produce").specId;
const CONTENT_RELEASE_SPEC_ID = getPipeline("content_release").specId;

function pipelineUnit(
  templateId: "content_produce" | "content_release",
  input: unknown,
  ctx: ToolBuildContext,
): ToolUnitDraft[] {
  const plan = buildPipelinePlan(templateId, input, ctx);
  return [
    {
      kind: "pipeline_orchestrator",
      payload: { templateId: plan.templateId, input: plan.input, plan },
      laneContext: {},
      costEstimate: plan.creditsTotal,
      costUsdEstimate: plan.costUsdTotal,
    },
  ];
}

function assertProjectMatches(
  toolId: string,
  inputProjectId: string,
  ctx: { projectId: string | null },
): void {
  if (ctx.projectId !== inputProjectId) {
    throw new ToolInputError(toolId, ["projectId не совпадает с проектом запуска"]);
  }
}

export const contentPlan = defineTool({
  id: "content_plan",
  specId: CONTENT_PRODUCE_SPEC_ID,
  tier: "T2",
  titleRu: "План контента",
  descriptionRu:
    "Сохраняет план статьи, владельца, primary URL, семантическое ядро и проверяемые источники как immutable plan-версию. Для refresh обязательны исходная версия и причина.",
  schema: contentProduceInputSchema,
  buildUnits(input, ctx) {
    assertProjectMatches("content_plan", input.projectId, ctx);
    return [
      {
        kind: "content_plan",
        payload: { ...input },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const contentProduce = defineTool({
  id: "content_produce",
  specId: CONTENT_PRODUCE_SPEC_ID,
  tier: "T2",
  titleRu: "Производство статьи",
  descriptionRu:
    "План → SERP-бриф → черновик → редактура → проверка источников → quality gates. Создаёт одну статью до ручного review; публикация выполняется отдельно.",
  schema: contentProduceInputSchema,
  buildUnits(input, ctx) {
    assertProjectMatches("content_produce", input.projectId, ctx);
    return pipelineUnit("content_produce", input, ctx);
  },
});

/** Refresh — тот же producer, но карточка не позволяет запустить его без lineage. */
export const contentRefreshInputSchema = contentProduceInputSchema.refine(
  (input) => Boolean(
    input.contentId
    && input.refreshFromVersionId
    && input.refreshReason?.trim(),
  ),
  {
    message: "Для refresh нужны contentId, refreshFromVersionId и refreshReason",
    path: ["refreshFromVersionId"],
  },
);

export const contentRefresh = defineTool({
  id: "content_refresh",
  specId: CONTENT_PRODUCE_SPEC_ID,
  tier: "T2",
  titleRu: "Обновление статьи",
  descriptionRu:
    "Создаёт candidate-версию существующей статьи через тот же content_produce: исходная версия и причина обязательны, результат снова требует review перед release.",
  schema: contentRefreshInputSchema,
  buildUnits(input, ctx) {
    assertProjectMatches("content_refresh", input.projectId, ctx);
    return pipelineUnit("content_produce", input, ctx);
  },
});

export const contentRelease = defineTool({
  id: "content_release",
  specId: CONTENT_RELEASE_SPEC_ID,
  tier: "T2",
  titleRu: "Публикация и откат статьи",
  descriptionRu:
    "Запускает publish или rollback точной версии через выбранный publication target. Операция фиксируется в плане; публикация требует отдельного approval и handler адаптера.",
  schema: contentReleaseInputSchema,
  buildUnits(input, ctx) {
    if (ctx.projectId === null) {
      throw new ToolInputError("content_release", ["Для release нужен проект запуска"]);
    }
    return pipelineUnit("content_release", input, ctx);
  },
});

export const CONTENT_TOOLS = [
  contentPlan,
  contentProduce,
  contentRefresh,
  contentRelease,
];
