import { z } from "zod";
import {
  collectionMethodSchema,
  creditsAmountSchema,
  engineSchema,
  jobKindSchema,
  laneSchema,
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
    llmPolicyVersion: z.number().int().optional(),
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
    const seen = new Set<number>();
    value.units.forEach((unit, index) => {
      if (unit.unitIndex !== undefined) {
        if (seen.has(unit.unitIndex)) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "unitIndex"],
            message: "duplicate unitIndex",
          });
        }
        seen.add(unit.unitIndex);
      }
      for (const dependency of unit.dependsOn ?? []) {
        if (dependency >= value.units.length) {
          ctx.addIssue({
            code: "custom",
            path: ["units", index, "dependsOn"],
            message: `dependsOn index ${dependency} is out of range`,
          });
        }
      }
    });
  });

export type EnqueueRunInput = z.input<typeof enqueueRunSchema>;
export type ParsedEnqueueRunInput = z.output<typeof enqueueRunSchema>;

export const enqueueUnitSchema = z.object({
  runId: uuidSchema,
  kind: jobKindSchema,
  lane: laneSchema,
  payload: z.record(z.string(), z.unknown()),
  unitIndex: z.int().min(0).optional(),
  dependsOn: z.array(uuidSchema).optional(),
  idempotencyKey: z.string().min(16).max(128),
  method: z.enum(["cloud", "browser"]).optional(),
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
