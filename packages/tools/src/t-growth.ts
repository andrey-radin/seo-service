import { z } from "zod";
import { uuidSchema } from "@seo/shared";
import { defineTool, ToolInputError, type ToolBuildContext } from "./types";

/**
 * Детерминированные growth-инструменты P4. Стоимость сети, LLM и внешних
 * провайдеров у них нулевая: читаются сохранённые версии/evidence, а обложка
 * собирается локально из SVG-шаблона.
 */

const projectScopeSchema = z.object({ projectId: uuidSchema });

export const nearDuplicateAuditInputSchema = projectScopeSchema.extend({
  /** Необязательная пара для проверки planned/candidate версии против живых. */
  sourceItemId: uuidSchema.optional(),
  sourceVersionId: uuidSchema.optional(),
  maxItems: z.int().min(2).max(500).default(200),
}).refine(
  (input) => Boolean(input.sourceItemId) === Boolean(input.sourceVersionId),
  { message: "sourceItemId и sourceVersionId задаются вместе", path: ["sourceVersionId"] },
);

export const imageCoverInputSchema = projectScopeSchema.extend({
  itemId: uuidSchema,
  versionId: uuidSchema,
  title: z.string().trim().min(1).max(160),
  brand: z.string().trim().max(120).optional(),
  subtitle: z.string().trim().max(200).optional(),
  alt: z.string().trim().min(1).max(500).optional(),
});

export const growthAdviceInputSchema = projectScopeSchema.extend({
  lookbackDays: z.int().min(1).max(365).default(28),
  expiresInDays: z.int().min(1).max(90).default(14),
  maxRecommendations: z.int().min(1).max(100).default(50),
});

function requireProject(toolId: string, inputProjectId: string, ctx: ToolBuildContext): void {
  if (ctx.projectId === null || ctx.projectId !== inputProjectId) {
    throw new ToolInputError(toolId, ["projectId не совпадает с проектом запуска"]);
  }
}

export const nearDuplicateAudit = defineTool({
  id: "near_duplicate_audit",
  specId: "F-GROWTH-01",
  tier: "T2",
  titleRu: "Аудит почти дублей",
  descriptionRu:
    "Сравнивает текущие live/draft версии статей проекта через title Jaccard, body Jaccard и <main> 5-gram containment. Возвращает отчёт прогона и не меняет контент.",
  schema: nearDuplicateAuditInputSchema,
  buildUnits(input, ctx) {
    requireProject("near_duplicate_audit", input.projectId, ctx);
    return [{ kind: "near_duplicate_audit", payload: { ...input }, laneContext: {}, costEstimate: 0 }];
  },
});

export const imageCover = defineTool({
  id: "image_cover",
  specId: "F-GROWTH-02",
  tier: "T2",
  titleRu: "Локальная обложка SVG",
  descriptionRu:
    "Детерминированная OG-обложка 1200×630 из локального SVG-шаблона без внешних провайдеров. Сохраняет alt, лицензию, MIME, размеры и точную принадлежность item/version.",
  schema: imageCoverInputSchema,
  buildUnits(input, ctx) {
    requireProject("image_cover", input.projectId, ctx);
    return [{ kind: "image_cover", payload: { ...input }, laneContext: {}, costEstimate: 0 }];
  },
});

export const growthAdvice = defineTool({
  id: "growth_advice",
  specId: "F-GROWTH-03",
  tier: "T2",
  titleRu: "Приоритетные growth-рекомендации",
  descriptionRu:
    "Собирает рекомендации из сохранённых gate failures, неудачных/непроверенных публикаций и audit findings. Идемпотентно обновляет strategy_recommendations со сроком действия; контент не меняет.",
  schema: growthAdviceInputSchema,
  buildUnits(input, ctx) {
    requireProject("growth_advice", input.projectId, ctx);
    return [{ kind: "growth_advice", payload: { ...input }, laneContext: {}, costEstimate: 0 }];
  },
});

export const GROWTH_TOOLS = [nearDuplicateAudit, imageCover, growthAdvice];
