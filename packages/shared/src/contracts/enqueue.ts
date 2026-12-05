import { z } from "zod";
import {
  collectionMethodSchema,
  creditsAmountSchema,
  engineSchema,
  jobKindSchema,
  runKindSchema,
  uuidSchema,
} from "./common";

/**
 * Публичный контракт постановки запуска (ТЗ §6, §14, §15.0).
 * enqueueRun — единственная точка входа; enqueueUnit — внутренний API оркестратора.
 */

export const laneContextSchema = z.object({
  method: z.enum(["cloud", "browser"]).optional(),
  renderJs: z.boolean().optional(),
  indexCheckSource: z.enum(["gsc_inspection", "webmaster", "serp_site"]).optional(),
  wordstatSource: z.enum(["cloud", "agent"]).optional(),
  iksTransport: z.enum(["http", "browser"]).optional(),
});

export type LaneContextInput = z.infer<typeof laneContextSchema>;

export const unitSpecSchema = z.object({
  kind: jobKindSchema,
  payload: z.record(z.string(), z.unknown()).default({}),
  /** Контекст для вычисления lane; lane никогда не задаётся вручную. */
  laneContext: laneContextSchema.default({}),
  /** Уже разрешённый метод (cloud|browser). auto запрещён на уровне unit. */
  method: z.enum(["cloud", "browser"]).optional(),
  /**
   * Для `neuro_check`: движок, под который резолвится сессия (§13.2).
   * Несколько движков в одном запуске — по unit на движок, иначе пришлось бы
   * резолвить одну сессию на всех.
   */
  neuroEngine: engineSchema.optional(),
  unitIndex: z.int().min(0).optional(),
  /** Индексы unit-джоб ЭТОГО run, от которых зависит выполнение. */
  dependsOn: z.array(z.int().min(0)).optional(),
  idempotencyKey: z.string().min(16).max(128).optional(),
  /** Смета кредитов за unit (numeric(12,4)). */
  costEstimate: creditsAmountSchema,
  /** Провайдерский бюджет $ (для ledger/guard). */
  costUsdEstimate: z.number().min(0).max(1_000_000).default(0),
});

export type UnitSpecInput = z.infer<typeof unitSpecSchema>;

/** Контекст API-side планирования, зафиксированный вместе с пайплайном. */
export const pipelineBuildContextSchema = z.object({
  projectId: uuidSchema.nullable(),
  region: z.string().min(1).optional(),
  device: z.enum(["desktop", "mobile", "tablet"]).optional(),
  method: z.enum(["cloud", "browser"]).optional(),
  llmModel: z.string().min(1).optional(),
  promptVersion: z.string().min(1).optional(),
  keywordSetSize: z.int().min(0).optional(),
  promptSetSize: z.int().min(0).optional(),
});

/**
 * Неизменяемый план сценария, созданный при постановке. Worker потребляет этот
 * снимок и не пересобирает units с другим контекстом/размерами наборов.
 */
export const frozenPipelinePlanSchema = z
  .object({
    templateId: z.string().min(1).max(128),
    specId: z.string().min(1).max(128),
    titleRu: z.string().min(1).max(500),
    input: z.record(z.string(), z.unknown()),
    context: pipelineBuildContextSchema,
    steps: z.array(
      z.object({
        stepId: z.string().min(1).max(128),
        order: z.int().min(0),
        kind: jobKindSchema,
        toolId: z.string().min(1).max(128),
        dependsOn: z.array(z.string().min(1).max(128)),
        unitIndex: z.int().min(0),
      }),
    ).min(1).max(100_000),
    units: z.array(unitSpecSchema).min(1).max(100_000),
    creditsTotal: creditsAmountSchema,
    costUsdTotal: z.number().min(0).max(1_000_000),
  })
  .superRefine((plan, ctx) => {
    const credits = plan.units.reduce((sum, unit) => sum + unit.costEstimate, 0);
    const usd = plan.units.reduce((sum, unit) => sum + unit.costUsdEstimate, 0);
    if (Math.abs(credits - plan.creditsTotal) > 0.0001) {
      ctx.addIssue({ code: "custom", path: ["creditsTotal"], message: "pipeline credit total mismatch" });
    }
    if (Math.abs(usd - plan.costUsdTotal) > 0.00000001) {
      ctx.addIssue({ code: "custom", path: ["costUsdTotal"], message: "pipeline USD total mismatch" });
    }
    if (plan.steps.length !== plan.units.length) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "pipeline must contain exactly one step per unit" });
    }

    plan.units.forEach((unit, index) => {
      if (unit.unitIndex !== index) {
        ctx.addIssue({
          code: "custom",
          path: ["units", index, "unitIndex"],
          message: "unitIndex must equal the unit position",
        });
      }
      const dependencies = unit.dependsOn ?? [];
      if (new Set(dependencies).size !== dependencies.length) {
        ctx.addIssue({ code: "custom", path: ["units", index, "dependsOn"], message: "duplicate unit dependency" });
      }
      for (const dependency of dependencies) {
        if (dependency >= index) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "dependsOn"],
            message: "pipeline dependencies must point to earlier units",
          });
        }
      }
    });

    const stepIndexById = new Map<string, number>();
    plan.steps.forEach((step, index) => {
      if (step.unitIndex !== index) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, "unitIndex"],
          message: "step unitIndex must equal the step position",
        });
      }
      if (index > 0 && step.order <= plan.steps[index - 1]!.order) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "order"], message: "pipeline steps must be strictly ordered" });
      }
      if (stepIndexById.has(step.stepId)) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "stepId"], message: "duplicate stepId" });
      }
      stepIndexById.set(step.stepId, index);
      if (plan.units[index]?.kind !== step.kind) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "kind"], message: "step kind does not match unit" });
      }

      const resolved: number[] = [];
      for (const dependencyId of step.dependsOn) {
        const dependencyIndex = stepIndexById.get(dependencyId);
        if (dependencyIndex === undefined || dependencyIndex >= index) {
          ctx.addIssue({
            code: "custom",
            path: ["steps", index, "dependsOn"],
            message: "step dependencies must resolve to earlier steps",
          });
        } else {
          resolved.push(dependencyIndex);
        }
      }
      const unitDependencies = plan.units[index]?.dependsOn ?? [];
      if (resolved.length !== unitDependencies.length
        || resolved.some((dependency, dependencyIndex) => dependency !== unitDependencies[dependencyIndex])) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", index, "dependsOn"],
          message: "step dependencies do not match unit dependencies",
        });
      }
    });
  });

export type FrozenPipelinePlan = z.infer<typeof frozenPipelinePlanSchema>;

export const runManifestSchema = z
  .object({
    toolId: z.string().optional(),
    toolVersion: z.string().optional(),
    crawlerVersion: z.string().optional(),
    rulesetVersion: z.string().optional(),
    scoringVersion: z.string().optional(),
    skillVersions: z.record(z.string(), z.string()).optional(),
    promptVersions: z.record(z.string(), z.string()).optional(),
    model: z.string().optional(),
    provider: z.string().optional(),
    dictionaryVersions: z.record(z.string(), z.string()).optional(),
    pslVersion: z.string().optional(),
    urlNormalizationVersion: z.string().optional(),
    configHash: z.string().optional(),
    inputParams: z.record(z.string(), z.unknown()).optional(),
    limits: z.record(z.string(), z.unknown()).optional(),
    region: z.string().optional(),
    device: z.enum(["desktop", "mobile", "tablet"]).optional(),
    serpMethod: collectionMethodSchema.optional(),
    neuroEngine: engineSchema.optional(),
    sessionId: uuidSchema.optional(),
    personalizationFlags: z.record(z.string(), z.unknown()).optional(),
    sourceProvenance: z.record(z.string(), z.unknown()).optional(),
    startedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .catchall(z.unknown());

export type RunManifest = z.infer<typeof runManifestSchema>;

export const enqueueRunSchema = z
  .object({
    kind: runKindSchema,
    projectId: uuidSchema.nullable().optional(),
    toolId: z.string().min(1).max(128).optional(),
    initiatedBy: uuidSchema,
    /** auto допустим только здесь и резолвится один раз. */
    method: collectionMethodSchema.optional(),
    manifest: runManifestSchema.default({}),
    units: z.array(unitSpecSchema).max(100_000),
    /** Только для «Пересчитать» (replay evidence). */
    parentRunId: uuidSchema.nullable().optional(),
    /** Для нейро: движок, под который резолвится сессия при постановке. */
    neuroEngine: engineSchema.optional(),
    /** Переопределение chunk size (<=1000), только для отладки/тестов. */
    chunkSize: z.int().min(1).max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "neuro" && !value.neuroEngine) {
      ctx.addIssue({
        code: "custom",
        path: ["neuroEngine"],
        message: "neuro runs require neuroEngine",
      });
    }
    if (value.kind === "pipeline") {
      const parsedPlan = frozenPipelinePlanSchema.safeParse(value.manifest.pipelinePlan);
      if (!parsedPlan.success) {
        ctx.addIssue({
          code: "custom",
          path: ["manifest", "pipelinePlan"],
          message: "pipeline runs require a valid frozen pipelinePlan",
        });
      }
    }

    value.units.forEach((unit, index) => {
      if (unit.unitIndex !== undefined && unit.unitIndex !== index) {
        ctx.addIssue({
          code: "custom",
          path: ["units", index, "unitIndex"],
          message: "unitIndex must equal the unit position",
        });
      }
      const dependencies = unit.dependsOn ?? [];
      if (new Set(dependencies).size !== dependencies.length) {
        ctx.addIssue({ code: "custom", path: ["units", index, "dependsOn"], message: "duplicate unit dependency" });
      }
      for (const dependency of dependencies) {
        if (dependency >= index || dependency >= value.units.length) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "dependsOn"],
            message: `dependsOn index ${dependency} must point to an earlier unit`,
          });
        }
      }

      if (unit.kind === "pipeline_orchestrator") {
        const parsedPlan = frozenPipelinePlanSchema.safeParse(unit.payload.plan);
        if (!parsedPlan.success) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "payload", "plan"],
            message: "pipeline_orchestrator requires a valid frozen plan",
          });
        } else if (unit.costEstimate !== parsedPlan.data.creditsTotal) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "costEstimate"],
            message: "pipeline_orchestrator costEstimate must equal plan.creditsTotal",
          });
        }
      }
    });
  });

export type EnqueueRunInput = z.input<typeof enqueueRunSchema>;
export type ParsedEnqueueRunInput = z.output<typeof enqueueRunSchema>;

/** Durable schedules consume the same frozen snapshot as manual enqueue. */
export const SCHEDULE_KINDS = [
  "content_produce",
  "content_release",
  "monitoring",
  "neuro_monitoring",
  "digest_weekly",
] as const;
export const scheduleKindSchema = z.enum(SCHEDULE_KINDS);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;

export const contentScheduleSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  run: enqueueRunSchema,
}).strict();

export type ContentScheduleSnapshot = z.infer<typeof contentScheduleSnapshotSchema>;

export const enqueueUnitSchema = z.object({
  runId: uuidSchema,
  kind: jobKindSchema,
  payload: z.record(z.string(), z.unknown()),
  unitIndex: z.int().min(0).optional(),
  dependsOn: z.array(uuidSchema).optional(),
  idempotencyKey: z.string().min(16).max(128),
  method: z.enum(["cloud", "browser"]).optional(),
  /** Контекст для серверного вычисления lane; caller не задаёт lane. */
  laneContext: laneContextSchema.optional(),
  costEstimate: creditsAmountSchema,
});

export type EnqueueUnitInput = z.infer<typeof enqueueUnitSchema>;

export interface RunCostEstimate {
  creditsTotal: number;
  costUsdTotal: number;
  unitCount: number;
}

export function estimateRunCost(units: readonly UnitSpecInput[]): RunCostEstimate {
  let creditsTotal = 0;
  let costUsdTotal = 0;
  for (const unit of units) {
    creditsTotal += unit.costEstimate;
    costUsdTotal += unit.costUsdEstimate;
  }
  return {
    creditsTotal: Math.round(creditsTotal * 10_000) / 10_000,
    costUsdTotal: Math.round(costUsdTotal * 100_000_000) / 100_000_000,
    unitCount: units.length,
  };
}

/** Текст честного отказа при нехватке кредитов (§14). */
export function creditsShortfallMessage(required: number, available: number): string {
  const need = Math.max(0, Math.round((required - available) * 10_000) / 10_000);
  return `Недостаточно кредитов: требуется ${required}, доступно ${available}, не хватает ${need}`;
}
