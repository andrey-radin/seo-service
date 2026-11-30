import type { z } from "zod";
import { unitSpecSchema, type UnitSpecInput } from "@seo/shared";
import {
  PIPELINES,
  PipelineNotFoundError,
  buildPipelinePlan,
  type PipelineDescriptor,
  type PipelinePlan,
} from "./pipelines";
import { T1_TOOLS } from "./t1";
import { T2_TOOLS } from "./t2";
import { T3_TOOLS } from "./t3";
import { CONTENT_TOOLS } from "./t-content";
import { GROWTH_TOOLS } from "./t-growth";
import {
  ToolInputError,
  ToolNotFoundError,
  type ToolBuildContext,
  type ToolDefinition,
  type ToolRunPlan,
  type ToolTier,
  type ToolUnitDraft,
} from "./types";

/** Реестр инструментов (§15): единственный источник списка, схем и смет. */

export type AnyTool = ToolDefinition<z.ZodType>;

export const TOOLS: readonly AnyTool[] = [...T1_TOOLS, ...T2_TOOLS, ...T3_TOOLS, ...CONTENT_TOOLS, ...GROWTH_TOOLS].map(
  (tool) => tool as unknown as AnyTool,
);

const TOOLS_BY_ID = new Map(TOOLS.map((tool) => [tool.id, tool]));

if (TOOLS_BY_ID.size !== TOOLS.length) {
  throw new Error("Duplicate tool ids in registry");
}

export function getTool(toolId: string): AnyTool {
  const tool = TOOLS_BY_ID.get(toolId);
  if (!tool) throw new ToolNotFoundError(toolId);
  return tool;
}

export interface ToolSummary {
  id: string;
  specId: string;
  tier: ToolTier;
  titleRu: string;
  descriptionRu: string;
}

export function listTools(): ToolSummary[] {
  return TOOLS.map((tool) => ({
    id: tool.id,
    specId: tool.specId,
    tier: tool.tier,
    titleRu: tool.titleRu,
    descriptionRu: tool.descriptionRu,
  }));
}

export interface ToolValidationResult {
  success: boolean;
  issues: string[];
}

/** Валидация входа для формы/сметы без постановки запуска (§15.0). */
export function validateToolInput(toolId: string, rawInput: unknown): ToolValidationResult {
  const tool = getTool(toolId);
  const parsed = tool.schema.safeParse(rawInput);
  if (parsed.success) return { success: true, issues: [] };
  return {
    success: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`,
    ),
  };
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const round8 = (value: number): number => Math.round(value * 100_000_000) / 100_000_000;

function normalizeUnits(toolId: string, drafts: readonly ToolUnitDraft[]): UnitSpecInput[] {
  if (drafts.length === 0) {
    throw new ToolInputError(toolId, ["tool produced no units"]);
  }

  const units = drafts.map((draft, index) => {
    const candidate = { ...draft, unitIndex: draft.unitIndex ?? index };
    const validated = unitSpecSchema.safeParse(candidate);
    if (!validated.success) {
      throw new Error(
        `${toolId}: invalid unit #${index}: ` +
          validated.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; "),
      );
    }
    return validated.data;
  });

  units.forEach((unit, index) => {
    for (const dependency of unit.dependsOn ?? []) {
      if (dependency >= units.length) {
        throw new Error(
          `${toolId}: unit #${index} depends on #${dependency}, but only ${units.length} units exist`,
        );
      }
      if (dependency === index) {
        throw new Error(`${toolId}: unit #${index} depends on itself`);
      }
    }
  });

  return units;
}

export function buildToolUnits(
  toolId: string,
  rawInput: unknown,
  ctx: ToolBuildContext,
): ToolRunPlan {
  const tool = getTool(toolId);
  const parsed = tool.schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ToolInputError(
      toolId,
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`),
    );
  }

  const units = normalizeUnits(toolId, tool.buildUnits(parsed.data, ctx));

  return {
    toolId: tool.id,
    specId: tool.specId,
    titleRu: tool.titleRu,
    input: parsed.data,
    units,
    creditsTotal: round4(units.reduce((sum, unit) => sum + unit.costEstimate, 0)),
    costUsdTotal: round8(units.reduce((sum, unit) => sum + unit.costUsdEstimate, 0)),
  };
}

// ---------------------------------------------------------------------------
// Пайплайны
// ---------------------------------------------------------------------------

export interface PipelineSummary {
  id: string;
  specId: string;
  titleRu: string;
  descriptionRu: string;
  tier: ToolTier;
  stepCount: number;
  stepTitlesRu: Record<string, string> | undefined;
}

export function listPipelines(): PipelineSummary[] {
  return PIPELINES.map((pipeline) => ({
    id: pipeline.id,
    specId: pipeline.specId,
    titleRu: pipeline.titleRu,
    descriptionRu: pipeline.descriptionRu,
    tier: pipeline.tier,
    stepCount: pipeline.stepIds.length,
    stepTitlesRu: pipeline.stepTitlesRu,
  }));
}

export function getPipelineDescriptor(templateId: string): PipelineDescriptor {
  const pipeline = PIPELINES.find((entry) => entry.id === templateId);
  if (!pipeline) throw new PipelineNotFoundError(templateId);
  return pipeline;
}

/** План запуска сценария: вход → шаги с depends_on → смета per-run. */
export function buildPipelineUnits(
  templateId: string,
  rawInput: unknown,
  ctx: ToolBuildContext,
): PipelinePlan {
  return buildPipelinePlan(templateId, rawInput, ctx);
}

/** Идентификатор инструмента-обёртки для сценария (runs.tool_id). */
export function pipelineToolId(templateId: string): string {
  return `pipeline:${templateId}`;
}

// Реэкспорт для потребителей реестра (web/worker).
export type { PipelinePlan } from "./pipelines";
export { PIPELINES } from "./pipelines";
