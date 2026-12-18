import { z } from "zod";
import {
  frozenPipelinePlanSchema,
  type FrozenPipelinePlan,
  type UnitSpecInput,
} from "@seo/shared";
import { PIPELINES, PipelineInputError, buildPipelinePlan } from "./pipelines";
import { buildToolUnits } from "./registry";
import { ToolInputError, type ToolBuildContext } from "./types";

/**
 * Спека pipeline-formalization: декларативные пользовательские пайплайны.
 *
 * Spec — jsonb { steps: [...] }; каждый шаг ссылается на инструмент реестра
 * (`ref` = toolId) или встроенный pipeline templateId. Шаг раскрывается в
 * units встроенного планировщика, dependsOn между шагами становится зависимостью
 * всех units шага от всех units зависимости (шаг ждёт завершения зависимости).
 *
 * `{{input.*}}`, `{{project.*}}`, `{{ctx.*}}` в строках input шага — шаблоны,
 * резолвятся при сборке плана (до freeze). Условия `condition` — минимальные:
 * path + equals/exists по scope; DSL нет.
 */

export const customPipelineConditionSchema = z
  .object({
    /** Путь в scope: `input.x.y`, `project.domain`, `ctx.region`. */
    path: z.string().min(1).max(200),
    equals: z.unknown().optional(),
    exists: z.boolean().optional(),
  })
  .strict();

export const customPipelineStepSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "step id: латиница, цифры, _ -"),
    /** toolId из реестра инструментов или templateId встроенного пайплайна. */
    ref: z.string().min(1).max(128),
    /** Явный вид ссылки; по умолчанию определяется по реестрам. */
    kind: z.enum(["tool", "pipeline"]).optional(),
    input: z.record(z.string(), z.unknown()).default({}),
    dependsOn: z.array(z.string().min(1).max(64)).max(20).default([]),
    condition: customPipelineConditionSchema.optional(),
  })
  .strict();

export const customPipelineSpecSchema = z
  .object({
    steps: z.array(customPipelineStepSchema).min(1).max(50),
  })
  .strict();

export type CustomPipelineSpec = z.infer<typeof customPipelineSpecSchema>;
export type CustomPipelineStep = z.infer<typeof customPipelineStepSchema>;

export class CustomPipelineSpecError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`custom pipeline spec: ${issues.join("; ")}`);
    this.name = "CustomPipelineSpecError";
    this.issues = issues;
  }
}

const PIPELINE_IDS = new Set<string>(PIPELINES.map((pipeline) => pipeline.id as string));

interface Scope {
  input: Record<string, unknown>;
  project: Record<string, unknown>;
  ctx: Record<string, unknown>;
}

function getPath(scope: Scope, path: string): unknown {
  const [root, ...rest] = path.split(".");
  let current: unknown =
    root === "input" ? scope.input : root === "project" ? scope.project : root === "ctx" ? scope.ctx : undefined;
  if (current === undefined && (root === "input" || root === "project" || root === "ctx")) return undefined;
  for (const key of rest) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function evalCondition(condition: z.infer<typeof customPipelineConditionSchema>, scope: Scope): boolean {
  const value = getPath(scope, condition.path);
  if (condition.exists !== undefined) return condition.exists === (value !== undefined);
  if (condition.equals !== undefined) {
    return JSON.stringify(value ?? null) === JSON.stringify(condition.equals ?? null);
  }
  return Boolean(value);
}

const TEMPLATE_RE = /\{\{\s*([A-Za-z]+)\.([A-Za-z0-9_.-]+?)\s*\}\}/g;

function resolveTemplates(value: unknown, scope: Scope, issues: string[], path: string): unknown {
  if (typeof value === "string") {
    if (!value.includes("{{")) return value;
    const resolved = value.replace(TEMPLATE_RE, (match, root: string, key: string) => {
      const found = getPath(scope, `${root}.${key}`);
      if (found === undefined) {
        issues.push(`${path}: шаблон ${match} не разрешён (нет значения в scope)`);
        return match;
      }
      return typeof found === "object" ? JSON.stringify(found) : String(found);
    });
    return resolved;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => resolveTemplates(item, scope, issues, `${path}[${index}]`));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        resolveTemplates(item, scope, issues, `${path}.${key}`),
      ]),
    );
  }
  return value;
}

function topoSort(
  steps: readonly CustomPipelineStep[],
): CustomPipelineStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const issues: string[] = [];
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (!byId.has(dep)) issues.push(`step ${step.id}: dependsOn ссылается на несуществующий шаг ${dep}`);
      if (dep === step.id) issues.push(`step ${step.id}: self-dependency`);
    }
  }
  if (issues.length > 0) throw new CustomPipelineSpecError(issues);

  const result: CustomPipelineStep[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (step: CustomPipelineStep): void => {
    const mark = state.get(step.id);
    if (mark === "done") return;
    if (mark === "visiting") throw new CustomPipelineSpecError([`цикл зависимостей на шаге ${step.id}`]);
    state.set(step.id, "visiting");
    for (const dep of step.dependsOn) {
      const depStep = byId.get(dep);
      if (depStep) visit(depStep);
    }
    state.set(step.id, "done");
    result.push(step);
  };
  for (const step of steps) visit(step);
  return result;
}

function resolveStepRef(step: CustomPipelineStep): { kind: "tool" | "pipeline"; ref: string } {
  if (step.kind) return { kind: step.kind, ref: step.ref };
  return { kind: PIPELINE_IDS.has(step.ref) ? "pipeline" : "tool", ref: step.ref };
}

export interface BuildCustomPipelineInput {
  spec: unknown;
  pipelineId: string;
  name: string;
  version: number;
  /** Вход запуска (замороженные параметры; доступны шагам как {{input.*}}). */
  input: Record<string, unknown>;
  ctx: ToolBuildContext;
  /** Поля проекта для {{project.*}} (id/name/domain). */
  project?: Record<string, unknown>;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const round8 = (value: number): number => Math.round(value * 100_000_000) / 100_000_000;

/**
 * Компилирует spec пользовательского пайплайна в FrozenPipelinePlan.
 * Выход валидируется той же схемой, что и встроенные планы — orchestrator
 * исполняет его без изменений.
 */
export function buildCustomPipelinePlan(raw: BuildCustomPipelineInput): FrozenPipelinePlan {
  const parsed = customPipelineSpecSchema.safeParse(raw.spec);
  if (!parsed.success) {
    throw new CustomPipelineSpecError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`),
    );
  }
  const spec = parsed.data;

  const scope: Scope = {
    input: raw.input,
    project: raw.project ?? {},
    ctx: {
      projectId: raw.ctx.projectId,
      ...(raw.ctx.region ? { region: raw.ctx.region } : {}),
      ...(raw.ctx.device ? { device: raw.ctx.device } : {}),
      ...(raw.ctx.method ? { method: raw.ctx.method } : {}),
    },
  };

  const ordered = topoSort(spec.steps);
  const active = ordered.filter(
    (step) => !step.condition || evalCondition(step.condition, scope),
  );
  if (active.length === 0) {
    throw new CustomPipelineSpecError(["все шаги отфильтрованы условиями (condition)"]);
  }
  const activeIds = new Set(active.map((step) => step.id));

  const units: UnitSpecInput[] = [];
  const stepsMeta: Array<{ stepId: string; order: number; kind: string; toolId: string; dependsOn: string[]; unitIndex: number }> = [];
  const unitStepId: string[] = [];
  /** unit indices, произведённые каждым активным шагом. */
  const unitsByStep = new Map<string, number[]>();

  for (const step of active) {
    const { kind, ref } = resolveStepRef(step);
    const issues: string[] = [];
    const resolvedInput = resolveTemplates(step.input, scope, issues, `step ${step.id}.input`);
    if (issues.length > 0) throw new CustomPipelineSpecError(issues);

    const mergedInput: Record<string, unknown> = {
      ...raw.input,
      ...(raw.ctx.projectId && raw.input.projectId === undefined ? { projectId: raw.ctx.projectId } : {}),
      ...(resolvedInput as Record<string, unknown>),
    };

    let produced: UnitSpecInput[];
    try {
      produced =
        kind === "pipeline"
          ? buildPipelinePlan(ref, mergedInput, raw.ctx).units
          : buildToolUnits(ref, mergedInput, raw.ctx).units;
    } catch (error) {
      if (error instanceof PipelineInputError || error instanceof ToolInputError) {
        throw new CustomPipelineSpecError([`step ${step.id} (${ref}): ${error.issues.join("; ")}`]);
      }
      throw error;
    }
    if (produced.length === 0) {
      throw new CustomPipelineSpecError([`step ${step.id} (${ref}) не произвёл units`]);
    }

    // Зависимости шага → все unit indices шагов-зависимостей (шаг ждёт их конца).
    const depUnitIndices = new Set<number>();
    for (const depId of step.dependsOn) {
      if (!activeIds.has(depId)) continue; // зависимость отфильтрована условием
      for (const index of unitsByStep.get(depId) ?? []) depUnitIndices.add(index);
    }

    const base = units.length;
    const localIds: string[] = [];
    produced.forEach((unit, localIndex) => {
      const globalIndex = base + localIndex;
      const internalDeps = (unit.dependsOn ?? []).map((dep) => base + dep);
      const mergedDeps = [...new Set([...internalDeps, ...depUnitIndices])].sort((a, b) => a - b);
      units.push({
        ...unit,
        unitIndex: globalIndex,
        ...(mergedDeps.length > 0 ? { dependsOn: mergedDeps } : {}),
      });
      const stepUnitId = produced.length === 1 ? step.id : `${step.id}#${localIndex}`;
      localIds.push(stepUnitId);
      unitStepId.push(stepUnitId);
      unitsByStep.set(step.id, [...(unitsByStep.get(step.id) ?? []), globalIndex]);
    });

    produced.forEach((_unit, localIndex) => {
      const globalIndex = base + localIndex;
      const deps = units[globalIndex]!.dependsOn ?? [];
      stepsMeta.push({
        stepId: localIds[localIndex]!,
        order: globalIndex,
        kind: units[globalIndex]!.kind,
        toolId: ref,
        dependsOn: deps.map((depIndex) => unitStepId[depIndex]!),
        unitIndex: globalIndex,
      });
    });
  }

  const creditsTotal = round4(units.reduce((sum, unit) => sum + unit.costEstimate, 0));
  const costUsdTotal = round8(units.reduce((sum, unit) => sum + unit.costUsdEstimate, 0));

  return frozenPipelinePlanSchema.parse({
    templateId: `custom:${raw.pipelineId}`,
    specId: "F-CUSTOM",
    titleRu: raw.name,
    input: raw.input,
    context: {
      projectId: raw.ctx.projectId,
      ...(raw.ctx.region ? { region: raw.ctx.region } : {}),
      ...(raw.ctx.device ? { device: raw.ctx.device } : {}),
      ...(raw.ctx.method ? { method: raw.ctx.method } : {}),
      ...(raw.ctx.llmModel ? { llmModel: raw.ctx.llmModel } : {}),
      ...(raw.ctx.promptVersion ? { promptVersion: raw.ctx.promptVersion } : {}),
      ...(raw.ctx.keywordSetSize === undefined ? {} : { keywordSetSize: raw.ctx.keywordSetSize }),
      ...(raw.ctx.promptSetSize === undefined ? {} : { promptSetSize: raw.ctx.promptSetSize }),
    },
    steps: stepsMeta,
    units,
    creditsTotal,
    costUsdTotal,
  });
}
