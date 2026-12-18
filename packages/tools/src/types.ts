import type { z } from "zod";
import type { Engine, JobKind, LaneContextInput, UnitSpecInput } from "@seo/shared";

/** Контракт инструмента (§15): Zod-схема входа + сборка unit-джоб. */

export type ToolTier = "T1" | "T2" | "T3";

export interface ToolUnitDraft {
  kind: JobKind;
  payload: Record<string, unknown>;
  laneContext: LaneContextInput;
  costEstimate: number;
  costUsdEstimate?: number;
  /** Индексы unit-джоб этого же инструмента, от которых зависит выполнение. */
  dependsOn?: number[];
  /** Порядковый номер unit внутри запуска (для fan-out инструментов). */
  unitIndex?: number;
  /**
   * `neuro_check`: движок unit-джобы. Сессия резолвится при постановке на
   * (purpose, engine, scope), поэтому движок обязан быть у каждого unit (§13.2).
   */
  neuroEngine?: Engine;
}

export interface ToolBuildContext {
  projectId: string | null;
  /** Значения по умолчанию из проекта (регион/устройство/метод). */
  region?: string;
  device?: "desktop" | "mobile" | "tablet";
  method?: "cloud" | "browser";
  /** Модель LLM для инструментов, где генерация опциональна. */
  llmModel?: string;
  promptVersion?: string;
  /**
   * Число фраз в наборе `keywordSetId`, уже разрешённом вызывающим. Нужно для
   * сметы инструментов, которые считают кредиты по фразам (F-T2-08): без него
   * резерв не посчитать, и инструмент не должен стартовать «бесплатно».
   */
  keywordSetSize?: number;
  /**
   * Число промптов в наборе `promptSetId` (F-T2-18). Без него смета берёт
   * верхнюю границу §13.4 (20), чтобы не резервировать «бесплатный» запуск.
   */
  promptSetSize?: number;
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  /** Стабильный id инструмента; попадает в runs.tool_id и tool_costs. */
  id: string;
  /** Идентификатор карточки ТЗ (F-T1-04 и т.п.) — для трассируемости. */
  specId: string;
  tier: ToolTier;
  titleRu: string;
  descriptionRu: string;
  schema: S;
  buildUnits: (input: z.output<S>, ctx: ToolBuildContext) => ToolUnitDraft[];
}

/** Сохраняет вывод схемы при объявлении инструмента. */
export function defineTool<S extends z.ZodType>(definition: ToolDefinition<S>): ToolDefinition<S> {
  return definition;
}

export interface ToolRunPlan {
  toolId: string;
  specId: string;
  titleRu: string;
  input: unknown;
  /** Нормализованные unit-спеки: defaults применены, значения проверены схемой §6. */
  units: UnitSpecInput[];
  creditsTotal: number;
  costUsdTotal: number;
}

export class ToolNotFoundError extends Error {
  constructor(toolId: string) {
    super(`Unknown tool: ${toolId}`);
    this.name = "ToolNotFoundError";
  }
}

export class ToolInputError extends Error {
  constructor(
    readonly toolId: string,
    readonly issues: string[],
  ) {
    super(`Invalid input for ${toolId}: ${issues.join("; ")}`);
    this.name = "ToolInputError";
  }
}
