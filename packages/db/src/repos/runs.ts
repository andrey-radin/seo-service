import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  computeSpend,
  errorClassDefinition,
  estimateRunCost,
  enqueueRunSchema,
  enqueueUnitSchema,
  frozenPipelinePlanSchema,
  idempotencyKey as buildIdempotencyKey,
  isTerminalRunStatus,
  resolveLane,
  resolveMethodAtEnqueue,
  chunkArray,
  chunkSizeFor,
  userMessageFor,
  type EnqueueRunInput,
  type EnqueueUnitInput,
  type ErrorClassCode,
  type FrozenPipelinePlan,
  type JobKind,
  type Lane,
  type ParsedEnqueueRunInput,
  type RunKind,
  type RunStatus,
  type UnitSpecInput,
} from "@seo/shared";
import type { Database } from "../client";
import { jobs, runs } from "../schema/index";
import { assertProjectAccess, type Actor } from "./access";
import {
  CreditsExhaustedError,
  getCreditsState,
  mskDate,
  releaseRunReserve,
  reserveCredits,
  settleUnitCredits,
} from "./credits";
import { findNeuroSession } from "./sessions";

/**
 * enqueueRun — единственная публичная точка постановки запусков (§14, §15.0).
 * enqueueUnit — внутренний API оркестратора пайплайна.
 */

export class MaintenanceError extends Error {
  constructor() {
    super("Сервис на обслуживании: идёт миграция БД, повторите позже");
    this.name = "MaintenanceError";
  }
}

export class EnqueueValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnqueueValidationError";
  }
}

export interface EnqueueDeps {
  /** Дневной лимит кредитов пользователя (из настроек/роли). */
  dailyCreditLimit: number;
  /** Есть ли ключ Yandex Cloud Search API (для резолва auto). */
  cloudSearchAvailable: boolean;
  /** Триал/ключ Wordstat Cloud. */
  cloudWordstatAvailable?: boolean;
  /** Реальная возможность выполнить browser SERP (Playwright/provider health). */
  browserSerpAvailable?: boolean;
  /** Admin override снимает дневной лимит. */
  adminCreditOverride?: boolean;
  /** Ограничение размера чанка из env (<=1000). */
  chunkSizeOverride?: number;
}

export interface EnqueueRunResult {
  runId: string;
  unitCount: number;
  chunks: number;
  creditsReserved: number;
  degradations: string[];
}

async function assertNotMigrating(db: Database): Promise<void> {
  const result = await db.execute<{ busy: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND classid = 42424242 AND objid = 1 AND granted
    ) AS busy
  `);
  if (result.rows[0]?.busy) {
    throw new MaintenanceError();
  }
}

function resolveUnitMethod(
  unit: UnitSpecInput,
  run: ParsedEnqueueRunInput,
  deps: EnqueueDeps,
): { method: "cloud" | "browser" | null; degradation: string | null } {
  const needsMethod = new Set<JobKind>([
    "serp_collect",
    "serp_position_check",
    "index_check",
    "tz_copywriting",
    "competitor_discovery",
    "cluster_by_top",
  ]);
  if (!needsMethod.has(unit.kind)) {
    return { method: unit.method ?? unit.laneContext.method ?? null, degradation: null };
  }

  const payloadMethod = unit.payload.requestedMethod;
  const requested =
    unit.method ??
    unit.laneContext.method ??
    (payloadMethod === "cloud" || payloadMethod === "browser" || payloadMethod === "auto"
      ? payloadMethod
      : undefined) ??
    run.method ??
    "auto";
  const engine = (unit.payload.engine as "yandex" | "google" | undefined) ?? "yandex";

  const resolved = resolveMethodAtEnqueue({
    method: requested,
    engine,
    hasCloudKey: deps.cloudSearchAvailable,
    cloudBudgetAvailable: deps.cloudSearchAvailable,
    browserAvailable: deps.browserSerpAvailable ?? false,
  });

  if (!resolved.method) {
    throw new EnqueueValidationError(
      `No collection method available for ${unit.kind} (${engine}): browser SERP is unavailable and no cloud method can be used`,
    );
  }
  return {
    method: resolved.method,
    degradation: resolved.degraded ? `serp_method_degraded:${resolved.degraded}` : null,
  };
}

function resolveUnit(
  unit: UnitSpecInput,
  run: ParsedEnqueueRunInput,
  deps: EnqueueDeps,
): { unit: UnitSpecInput; degradation: string | null } {
  const resolved = resolveUnitMethod(unit, run, deps);
  return {
    unit: {
      ...unit,
      method: resolved.method ?? undefined,
      laneContext: {
        ...unit.laneContext,
        ...(resolved.method ? { method: resolved.method } : {}),
      },
    },
    degradation: resolved.degradation,
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseFrozenPipelinePlan(rawPlan: unknown): FrozenPipelinePlan {
  const parsed = frozenPipelinePlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    throw new EnqueueValidationError(
      `Invalid frozen pipeline plan: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  return parsed.data;
}

function resolveFrozenPlan(
  rawPlan: unknown,
  run: ParsedEnqueueRunInput,
  deps: EnqueueDeps,
  degradations: string[],
): FrozenPipelinePlan {
  const parsed = parseFrozenPipelinePlan(rawPlan);
  if (parsed.context.projectId !== (run.projectId ?? null)) {
    throw new EnqueueValidationError("Frozen pipeline plan project does not match run");
  }
  const units = parsed.units.map((unit) => {
    const resolved = resolveUnit(unit, run, deps);
    if (resolved.degradation) degradations.push(resolved.degradation);
    return resolved.unit;
  });
  return deepFreeze(frozenPipelinePlanSchema.parse({ ...parsed, units }));
}

function samePlanUnits(
  plan: FrozenPipelinePlan,
  units: readonly UnitSpecInput[],
  run: ParsedEnqueueRunInput,
  deps: EnqueueDeps,
): boolean {
  return plan.units.length === units.length && plan.units.every((planned, index) => {
    const unit = units[index];
    return unit !== undefined
      && isDeepStrictEqual(planned, resolveUnit(unit, run, deps).unit);
  });
}

export async function enqueueRun(
  db: Database,
  actor: Actor,
  rawInput: EnqueueRunInput,
  deps: EnqueueDeps,
): Promise<EnqueueRunResult> {
  const parsed = enqueueRunSchema.parse(rawInput);

  if (parsed.projectId) {
    await assertProjectAccess(db, actor, parsed.projectId);
  }

  await assertNotMigrating(db);

  const degradations: string[] = [];
  let units = parsed.units;
  let pipelinePlan: FrozenPipelinePlan | undefined;
  const orchestrator = units.find((unit) => unit.kind === "pipeline_orchestrator");
  const planCandidate =
    parsed.kind === "pipeline"
      ? parsed.manifest.pipelinePlan
      : orchestrator?.payload.plan;
  if (planCandidate !== undefined && planCandidate !== null) {
    pipelinePlan = resolveFrozenPlan(planCandidate, parsed, deps, degradations);
    if (orchestrator && orchestrator.payload.templateId !== pipelinePlan.templateId) {
      throw new EnqueueValidationError("pipeline_orchestrator templateId does not match frozen plan");
    }
    if (parsed.kind === "pipeline") {
      if (parsed.toolId && parsed.toolId !== `pipeline:${pipelinePlan.templateId}`) {
        throw new EnqueueValidationError("pipeline toolId does not match frozen plan");
      }
      if (!samePlanUnits(pipelinePlan, units, parsed, deps)) {
        throw new EnqueueValidationError("pipeline units do not match frozen plan");
      }
      units = pipelinePlan.units;
    } else {
      units = units.map((unit) =>
        unit.kind === "pipeline_orchestrator"
          ? { ...unit, payload: { ...unit.payload, plan: pipelinePlan } }
          : unit,
      );
    }
  }

  // 1) Нейро-сессия резолвится ДО создания run (без fallback, без автосоздания).
  //    Движков в запуске может быть несколько (§13.3: prompt × engine), поэтому
  //    сессия резолвится на unit: у каждого neuro_check свой `neuroEngine`.
  const neuroSessionByEngine = new Map<string, string>();
  let neuroSessionScope: "project" | "workspace" | undefined;
  // В tool-пути units = [pipeline_orchestrator], реальные шаги — в pipelinePlan.units.
  const neuroScanUnits = parsed.kind === "pipeline" ? units : (pipelinePlan?.units ?? units);
  const needsNeuroSession =
    parsed.kind === "neuro" || neuroScanUnits.some((unit) => unit.kind === "neuro_check");
  if (needsNeuroSession) {
    const engines = new Set<string>();
    for (const unit of neuroScanUnits) {
      if (parsed.kind !== "neuro" && unit.kind !== "neuro_check") continue;
      const direct = unit.neuroEngine ?? parsed.neuroEngine;
      const unitEngines = new Set<string>();
      if (direct) {
        unitEngines.add(direct);
      } else if (Array.isArray(unit.payload?.engines)) {
        // Пайплайн-юнит `neuro_check` несёт список движков в payload (§13.3):
        // фан-аут по движкам выполняет handler, здесь резолвим сессии всех.
        for (const item of unit.payload.engines) {
          if (typeof item === "string" && item.length > 0) unitEngines.add(item);
        }
      }
      if (unitEngines.size === 0) {
        throw new EnqueueValidationError("neuroEngine is required for neuro checks");
      }
      for (const engine of unitEngines) engines.add(engine);
    }
    if (engines.size === 0 && parsed.neuroEngine) engines.add(parsed.neuroEngine);

    for (const engine of engines) {
      const found = await findNeuroSession(db, parsed.projectId ?? null, engine as never);
      if ("missing" in found) {
        throw new EnqueueValidationError(
          `Сессия не настроена (${engine}). Создайте её в настройках (session_missing)`,
        );
      }
      neuroSessionByEngine.set(engine, found.session.id);
      // Достаточно одной workspace-сессии, чтобы требовать общий аккаунт.
      if (found.scope === "workspace") neuroSessionScope = "workspace";
      else neuroSessionScope ??= "project";
      if (!found.session.volumeEncrypted) {
        degradations.push("session_volume_not_encrypted");
      }
    }
  }

  // 2) Resolve unit methods and lanes.
  const resolvedUnits = units.map((unit) => resolveUnit(unit, parsed, deps));
  const resolvedMethods = resolvedUnits.map((entry) => ({
    method: entry.unit.method ?? null,
    degradation: entry.degradation,
  }));
  units = resolvedUnits.map((entry) => entry.unit);
  const runMethod =
    resolvedMethods.find((entry) => entry.method !== null)?.method ??
    (parsed.method === "browser" ? "browser" : parsed.method === "cloud" ? "cloud" : undefined);

  for (const entry of resolvedMethods) {
    if (entry.degradation) degradations.push(entry.degradation);
  }

  // 3) Смета и резерв (одна транзакция на резерв).
  const estimate = estimateRunCost(units);
  const runId = randomUUID();
  const creditDate = mskDate();

  const manifest: Record<string, unknown> = {
    ...parsed.manifest,
    ...(pipelinePlan ? { pipelinePlan } : {}),
    serpMethod: runMethod,
    ...(parsed.neuroEngine ? { neuroEngine: parsed.neuroEngine } : {}),
    ...(neuroSessionByEngine.size === 1
      ? { sessionId: [...neuroSessionByEngine.values()][0] }
      : {}),
    ...(neuroSessionByEngine.size > 1
      ? {
          neuroSessions: [...neuroSessionByEngine.entries()].map(([engine, sessionId]) => ({
            engine,
            sessionId,
          })),
        }
      : {}),
    ...(degradations.length > 0 ? { degradations } : {}),
    ...(neuroSessionScope ? { neuroSessionScope } : {}),
    creditDate,
  };

  // 4) Полный план создаётся одной транзакцией. UUID зависимостей известны
  // заранее, поэтому чанковая вставка не оставляет частично живой run.
  const unitsWithIndex = units.map((unit, index) => ({ unit, index }));
  const strictestChunk = Math.min(
    ...units.map((unit) => chunkSizeFor(unit.kind, parsed.chunkSize ?? deps.chunkSizeOverride)),
    parsed.chunkSize ?? deps.chunkSizeOverride ?? 1000,
  );
  const chunkSize = Number.isFinite(strictestChunk) ? strictestChunk : 1000;
  const chunks = chunkArray(unitsWithIndex, Math.max(1, chunkSize));
  const jobIds = units.map(() => randomUUID());
  const jobIdByIndex = new Map<number, string>(
    units.map((unit, index) => [unit.unitIndex ?? index, jobIds[index]!]),
  );

  await db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx.insert(runs).values({
      id: runId,
      projectId: parsed.projectId ?? null,
      kind: parsed.kind,
      toolId: parsed.toolId ?? null,
      status: "queued",
      manifest,
      creditsReserved: estimate.creditsTotal,
      initiatedBy: actor.userId,
      parentRunId: parsed.parentRunId ?? null,
      degradations,
    });

    for (const chunk of chunks) {
      const rows = chunk.map(({ unit, index }) => {
        const resolved = resolvedMethods[index];
        const method = resolved?.method ?? null;
        const lane: Lane = resolveLane(unit.kind, {
          ...unit.laneContext,
          method: method ?? undefined,
          renderJs: unit.laneContext.renderJs,
        });
        const unitEngine = unit.neuroEngine ?? parsed.neuroEngine;
        const unitSessionId =
          unitEngine && (unit.kind === "neuro_check" || parsed.kind === "neuro")
            ? neuroSessionByEngine.get(unitEngine)
            : undefined;
        const unitIndex = unit.unitIndex ?? index;
        const dependsOn = (unit.dependsOn ?? []).map((dependencyIndex) => {
          const dependencyId = jobIdByIndex.get(dependencyIndex);
          if (!dependencyId) throw new EnqueueValidationError("Unit dependency does not resolve");
          return dependencyId;
        });
        return {
          id: jobIds[index]!,
          runId,
          kind: unit.kind,
          payload: {
            ...unit.payload,
            ...(unitSessionId ? { sessionId: unitSessionId } : {}),
          },
          lane,
          method,
          // Оркестратор — не плановый unit: unit_index=NULL, иначе он занимает
          // позицию 0 замороженного плана и ломает enqueuePipelinePlan.
          unitIndex: unit.kind === "pipeline_orchestrator" ? null : unitIndex,
          dependsOn: dependsOn.length > 0 ? dependsOn : null,
          idempotencyKey:
            unit.idempotencyKey ??
            buildIdempotencyKey({ runId, kind: unit.kind, unitIndex }),
          status: "queued" as const,
          costEstimate: unit.costEstimate,
        };
      });

      await tx.insert(jobs).values(rows).returning({ id: jobs.id });
    }

    // Lock order is run -> jobs -> credits. The run row was inserted above;
    // reserve only after the complete job set exists in this transaction.
    if (estimate.creditsTotal > 0) {
      await reserveCredits(tx, {
        userId: actor.userId,
        runId,
        amount: estimate.creditsTotal,
        dailyLimit: deps.dailyCreditLimit,
        date: creditDate,
        override: deps.adminCreditOverride,
      });
    }
  });

  return {
    runId,
    unitCount: units.length,
    chunks: chunks.length,
    creditsReserved: estimate.creditsTotal,
    degradations,
  };
}

/** Внутренний API постановки unit-джоб пайплайна и доменных follow-up задач. */
export interface EnqueueUnitParams extends EnqueueUnitInput {
  /** Зафиксированный план: repository проверяет проект и соответствие unit. */
  pipelinePlan?: FrozenPipelinePlan;
  /** @deprecated Совместимость старых caller-ов; lane всегда вычисляется на сервере. */
  lane?: Lane;
  /** @deprecated Совместимость старых caller-ов; billing берётся из заблокированного run. */
  actorUserId?: string;
  /** @deprecated Совместимость старых caller-ов; игнорируется. */
  dailyCreditLimit?: number;
  /** @deprecated Совместимость старых caller-ов; игнорируется. */
  creditDate?: string;
}

/** Значение строкового поля манифеста (манифест — свободный JSON). */
function manifestString(manifest: Record<string, unknown>, key: string): string | undefined {
  const value = manifest[key];
  return typeof value === "string" ? value : undefined;
}

type ExistingUnitJob = typeof jobs.$inferSelect;

function assertSameUnit(
  existing: ExistingUnitJob,
  params: EnqueueUnitInput,
  lane: Lane,
  method: "cloud" | "browser" | null,
): void {
  const same = existing.kind === params.kind
    && existing.idempotencyKey === params.idempotencyKey
    && existing.lane === lane
    && existing.method === method
    && existing.unitIndex === (params.unitIndex ?? null)
    && isDeepStrictEqual(existing.dependsOn ?? null, params.dependsOn ?? null)
    && isDeepStrictEqual(existing.payload, params.payload)
    && Number(existing.costEstimate) === Number(params.costEstimate.toFixed(4));
  if (!same) {
    throw new EnqueueValidationError(
      `Unit idempotency key ${params.idempotencyKey} already belongs to a different unit specification`,
    );
  }
}

async function assertPlannedUnit(
  db: Database,
  input: EnqueueUnitInput,
  plan: FrozenPipelinePlan,
  method: "cloud" | "browser" | null,
): Promise<void> {
  const planned = input.unitIndex === undefined ? undefined : plan.units[input.unitIndex];
  const same = planned !== undefined
    && (planned.unitIndex ?? input.unitIndex) === input.unitIndex
    && planned.kind === input.kind
    && isDeepStrictEqual(planned.payload, input.payload)
    && isDeepStrictEqual(planned.laneContext, input.laneContext ?? {})
    && (planned.method ?? planned.laneContext.method ?? null) === method
    && planned.costEstimate === input.costEstimate
    && input.idempotencyKey === (
      planned.idempotencyKey ??
      buildIdempotencyKey({ runId: input.runId, kind: planned.kind, unitIndex: input.unitIndex })
    );
  if (!same || !planned) {
    throw new EnqueueValidationError("Unit does not match frozen pipeline plan");
  }

  const dependencyIndices = planned.dependsOn ?? [];
  const dependencyIds: string[] = [];
  if (dependencyIndices.length > 0) {
    const dependencies = await db
      .select({ id: jobs.id, unitIndex: jobs.unitIndex })
      .from(jobs)
      .where(and(eq(jobs.runId, input.runId), inArray(jobs.unitIndex, dependencyIndices)));
    const idByIndex = new Map(dependencies.map((row) => [row.unitIndex, row.id]));
    for (const index of dependencyIndices) {
      const id = idByIndex.get(index);
      if (!id) throw new EnqueueValidationError("Unit does not match frozen pipeline plan");
      dependencyIds.push(id);
    }
  }
  if (!isDeepStrictEqual(input.dependsOn ?? [], dependencyIds)) {
    throw new EnqueueValidationError("Unit does not match frozen pipeline plan");
  }
}

export async function enqueueUnit(db: Database, params: EnqueueUnitParams): Promise<string> {
  const parsed = enqueueUnitSchema.safeParse(params);
  if (!parsed.success) {
    throw new EnqueueValidationError(
      `Invalid enqueue unit: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }
  const input = parsed.data;
  const laneContext = input.laneContext ?? {};
  const method = input.method ?? laneContext.method;
  const resolvedMethod = method ?? null;
  const lane = resolveLane(input.kind, { ...laneContext, method: resolvedMethod ?? undefined });

  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    // Serialize every unit enqueue for this run. A retry after a partial
    // orchestrator pass then observes the jobs committed by the previous pass.
    const [run] = await tx.select().from(runs).where(eq(runs.id, input.runId)).limit(1).for("update");
    if (!run) throw new EnqueueValidationError("Run not found");
    if (run.cancelRequested) throw new EnqueueValidationError("Run cancellation requested");
    if (isTerminalRunStatus(run.status)) {
      throw new EnqueueValidationError(`Run is terminal (${run.status})`);
    }

    const storedPlan = run.manifest.pipelinePlan === undefined || run.manifest.pipelinePlan === null
      ? undefined
      : parseFrozenPipelinePlan(run.manifest.pipelinePlan);
    if (storedPlan && storedPlan.context.projectId !== (run.projectId ?? null)) {
      throw new EnqueueValidationError("Frozen pipeline plan project does not match run");
    }
    if (params.pipelinePlan !== undefined) {
      const plan = parseFrozenPipelinePlan(params.pipelinePlan);
      if (plan.context.projectId !== (run.projectId ?? null)) {
        throw new EnqueueValidationError("Frozen pipeline plan project does not match run");
      }
      if (!storedPlan || !isDeepStrictEqual(storedPlan, plan)) {
        throw new EnqueueValidationError("Supplied pipeline plan does not match run");
      }
      await assertPlannedUnit(tx, input, plan, resolvedMethod);
    } else if (storedPlan && input.unitIndex !== undefined) {
      // Positional pipeline units are never caller-authored follow-ups. Their
      // shared reserve was created with the verified plan frozen on the run.
      await assertPlannedUnit(tx, input, storedPlan, resolvedMethod);
    }
    const reserveCoveredByPlan = storedPlan !== undefined && input.unitIndex !== undefined;

    const [existing] = await tx.select().from(jobs).where(and(
      eq(jobs.runId, input.runId),
      eq(jobs.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (existing) {
      assertSameUnit(existing, input, lane, resolvedMethod);
      return existing.id;
    }

    const inserted = await tx
      .insert(jobs)
      .values({
        runId: input.runId,
        kind: input.kind,
        payload: input.payload,
        lane,
        method: resolvedMethod,
        unitIndex: input.unitIndex ?? null,
        dependsOn: input.dependsOn ?? null,
        idempotencyKey: input.idempotencyKey,
        status: "queued",
        costEstimate: input.costEstimate,
      })
      .onConflictDoNothing({ target: [jobs.runId, jobs.idempotencyKey] })
      .returning({ id: jobs.id });
    const insertedId = inserted[0]?.id;
    if (!insertedId) {
      // Defensive conflict path for writers that do not take the run lock.
      // Never reserve credits for a job that lost the unique-key race.
      const [winner] = await tx.select().from(jobs).where(and(
        eq(jobs.runId, input.runId),
        eq(jobs.idempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (!winner) throw new EnqueueValidationError("Unit enqueue conflict could not be resolved");
      assertSameUnit(winner, input, lane, resolvedMethod);
      return winner.id;
    }

    if (input.costEstimate > 0 && !reserveCoveredByPlan) {
      const creditDate = manifestString(run.manifest, "creditDate") ?? mskDate(run.createdAt);
      const creditState = await getCreditsState(tx, run.initiatedBy, creditDate);
      if (!creditState) throw new Error("Credits state not found");
      await reserveCredits(tx, {
        userId: run.initiatedBy,
        runId: input.runId,
        amount: input.costEstimate,
        dailyLimit: creditState.dailyLimit,
        date: creditDate,
      });
      await tx
        .update(runs)
        .set({ creditsReserved: sql`${runs.creditsReserved} + ${input.costEstimate}::numeric` })
        .where(eq(runs.id, input.runId));
    }
    return insertedId;
  });
}

/**
 * Atomically materialize every unit of the immutable run plan. The shared credit
 * reserve already belongs to the run/orchestrator, so this path never bills and
 * never accepts caller-provided lanes or settlement instructions.
 */
export async function enqueuePipelinePlan(
  db: Database,
  input: { runId: string; plan: FrozenPipelinePlan },
): Promise<Array<{ unitIndex: number; jobId: string }>> {
  const suppliedPlan = parseFrozenPipelinePlan(input.plan);

  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const [run] = await tx.select().from(runs).where(eq(runs.id, input.runId)).limit(1).for("update");
    if (!run) throw new EnqueueValidationError("Run not found");
    if (run.cancelRequested) throw new EnqueueValidationError("Run cancellation requested");
    if (isTerminalRunStatus(run.status)) {
      throw new EnqueueValidationError(`Run is terminal (${run.status})`);
    }
    if (suppliedPlan.context.projectId !== (run.projectId ?? null)) {
      throw new EnqueueValidationError("Frozen pipeline plan project does not match run");
    }
    const storedPlan = parseFrozenPipelinePlan(run.manifest.pipelinePlan);
    if (!isDeepStrictEqual(storedPlan, suppliedPlan)) {
      throw new EnqueueValidationError("Supplied pipeline plan does not match run");
    }

    const existingRows = await tx.select().from(jobs).where(and(
      eq(jobs.runId, input.runId),
      sql`${jobs.unitIndex} IS NOT NULL`,
    ));
    const existingByIndex = new Map<number, ExistingUnitJob>();
    for (const row of existingRows) {
      if (row.unitIndex === null) continue;
      const previous = existingByIndex.get(row.unitIndex);
      if (previous && previous.id !== row.id) {
        throw new EnqueueValidationError("Pipeline plan contains duplicate unit positions");
      }
      existingByIndex.set(row.unitIndex, row);
    }

    for (const unitIndex of existingByIndex.keys()) {
      const planned = suppliedPlan.units[unitIndex];
      if (!planned || (planned.unitIndex ?? unitIndex) !== unitIndex) {
        throw new EnqueueValidationError("Pipeline plan contains unexpected unit positions");
      }
    }

    const jobIdByIndex = new Map<number, string>();
    const newRows: Array<typeof jobs.$inferInsert> = [];
    for (const [index, unit] of suppliedPlan.units.entries()) {
      const unitIndex = unit.unitIndex ?? index;
      const method = unit.method ?? unit.laneContext.method ?? null;
      const lane = resolveLane(unit.kind, { ...unit.laneContext, method: method ?? undefined });
      const dependsOn = (unit.dependsOn ?? []).map((dependencyIndex) => {
        const dependencyId = jobIdByIndex.get(dependencyIndex);
        if (!dependencyId) throw new EnqueueValidationError("Unit dependency does not resolve");
        return dependencyId;
      });
      const params: EnqueueUnitInput = {
        runId: input.runId,
        kind: unit.kind,
        payload: unit.payload,
        unitIndex,
        dependsOn: dependsOn.length > 0 ? dependsOn : undefined,
        idempotencyKey:
          unit.idempotencyKey ??
          buildIdempotencyKey({ runId: input.runId, kind: unit.kind, unitIndex }),
        method: method ?? undefined,
        laneContext: unit.laneContext,
        costEstimate: unit.costEstimate,
      };
      const existing = existingByIndex.get(unitIndex);
      if (existing) {
        assertSameUnit(existing, params, lane, method);
        jobIdByIndex.set(unitIndex, existing.id);
        continue;
      }

      const id = randomUUID();
      jobIdByIndex.set(unitIndex, id);
      newRows.push({
        id,
        runId: input.runId,
        kind: unit.kind,
        payload: unit.payload,
        lane,
        method,
        unitIndex,
        dependsOn: dependsOn.length > 0 ? dependsOn : null,
        idempotencyKey: params.idempotencyKey,
        status: "queued",
        costEstimate: unit.costEstimate,
      });
    }

    for (const chunk of chunkArray(newRows, 1000)) {
      const inserted = await tx.insert(jobs).values(chunk).returning({ id: jobs.id });
      if (inserted.length !== chunk.length) {
        throw new EnqueueValidationError("Pipeline plan insert was incomplete");
      }
    }

    return suppliedPlan.units.map((unit, index) => ({
      unitIndex: unit.unitIndex ?? index,
      jobId: jobIdByIndex.get(unit.unitIndex ?? index)!,
    }));
  });
}

export interface ClaimedJob {
  id: string;
  runId: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  lane: Lane;
  method: "cloud" | "browser" | null;
  unitIndex: number | null;
  attempts: number;
  maxAttempts: number;
  costEstimate: number;
}

export async function claimJobs(
  db: Database,
  input: { lane: Lane; workerId: string; limit: number },
): Promise<ClaimedJob[]> {
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 1000) {
    throw new EnqueueValidationError("Queue claim limit must be between 1 and 1000");
  }
  if (!input.workerId || input.workerId.length > 200) {
    throw new EnqueueValidationError("Invalid worker id");
  }
  const result = await db.execute<{
    id: string;
    runId: string;
    kind: string;
    payload: Record<string, unknown>;
    lane: string;
    method: string | null;
    unitIndex: number | null;
    attempts: number;
    maxAttempts: number;
    costEstimate: number;
  }>(sql`
    SELECT id, run_id AS "runId", kind, payload, lane, method,
           unit_index AS "unitIndex", attempts, max_attempts AS "maxAttempts",
           cost_estimate AS "costEstimate"
    FROM public.broker_claim_jobs(${input.lane}, ${input.workerId}, ${input.limit})
  `);

  return result.rows.map((row) => ({
    id: row.id,
    runId: row.runId,
    kind: row.kind as JobKind,
    payload: row.payload,
    lane: row.lane as Lane,
    method: row.method as "cloud" | "browser" | null,
    unitIndex: row.unitIndex,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    costEstimate: Number(row.costEstimate),
  }));
}

export async function heartbeatJob(
  db: Database,
  jobId: string,
  workerId: string,
  attempts: number,
): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET heartbeat_at = now(), updated_at = now()
    WHERE id = ${jobId}
      AND locked_by = ${workerId}
      AND attempts = ${attempts}
      AND status IN ('running', 'paused')
  `);
}

export interface ReclaimResult {
  requeued: number;
  deadJobIds: string[];
  dead: Array<{ jobId: string; runId: string }>;
}

export async function reclaimStaleJobs(
  db: Database,
  staleMinutes: number,
  lane?: Lane,
): Promise<ReclaimResult> {
  const result = await db.execute<{ id: string; runId: string; died: boolean }>(sql`
    SELECT id, run_id AS "runId", died
    FROM public.broker_reclaim_jobs(${staleMinutes}, ${lane ?? null})
  `);
  return {
    requeued: result.rows.filter((row) => !row.died).length,
    deadJobIds: result.rows.filter((row) => row.died).map((row) => row.id),
    dead: result.rows
      .filter((row) => row.died)
      .map((row) => ({ jobId: row.id, runId: row.runId })),
  };
}

export interface RunBillingContext {
  runId: string;
  initiatedBy: string;
  creditDate: string;
  dailyLimit: number;
  status: RunStatus;
}

/**
 * Контекст для достановки unit-джоб оркестратором: кто платит, кредитный день,
 * дневной лимит. Сам резерв пайплайна уже создан при enqueueRun.
 */
export async function getRunBillingContext(
  db: Database,
  runId: string,
): Promise<RunBillingContext | null> {
  const result = await db.execute<{ initiatedBy: string; creditDate: string; status: string }>(sql`
    SELECT initiated_by AS "initiatedBy",
           COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate",
           status
    FROM runs WHERE id = ${runId}
  `);
  const row = result.rows[0];
  if (!row) return null;
  const state = await getCreditsState(db, row.initiatedBy, row.creditDate);
  return {
    runId,
    initiatedBy: row.initiatedBy,
    creditDate: row.creditDate,
    dailyLimit: state?.dailyLimit ?? 0,
    status: row.status as RunStatus,
  };
}

export interface RunJobContext {
  runId: string;
  projectId: string | null;
  kind: RunKind;
  toolId: string | null;
  status: RunStatus;
  manifest: Record<string, unknown>;
  initiatedBy: string;
  creditDate: string;
}

/**
 * §9.3: workspace, в котором выполняется run.
 *
 * Настройки LLM per-task задаются на workspace, а джоба знает только `runId`.
 * Поэтому воркер спрашивает workspace у run, а не угадывает «единственный
 * попавшийся»: иначе в мульти-workspace развёртывании модель одной команды
 * применилась бы к данным другой.
 */
/** Narrow broker lookup; unlike getRunWorkspaceId it does not require a GUC. */
export async function getRunWorkspaceIdForBroker(db: Database, runId: string): Promise<string | null> {
  const result = await db.execute<{ workspaceId: string | null }>(sql`
    SELECT public.broker_run_workspace(${runId}::uuid) AS "workspaceId"
  `);
  return result.rows[0]?.workspaceId ?? null;
}

export async function getRunWorkspaceId(db: Database, runId: string): Promise<string | null> {
  const result = await db.execute<{ workspaceId: string }>(sql`
    SELECT u.workspace_id AS "workspaceId"
    FROM runs r
    JOIN users u ON u.id = r.initiated_by
    WHERE r.id = ${runId}
  `);
  return result.rows[0]?.workspaceId ?? null;
}

/** Контекст run для обработчиков джоб: проект, манифест, плательщик. */
export async function getRunJobContext(
  db: Database,
  runId: string,
): Promise<RunJobContext | null> {
  const result = await db.execute<{
    runId: string;
    projectId: string | null;
    kind: string;
    toolId: string | null;
    status: string;
    manifest: Record<string, unknown> | null;
    initiatedBy: string;
    creditDate: string;
  }>(sql`
    SELECT id AS "runId", project_id AS "projectId", kind, tool_id AS "toolId", status,
           manifest,
           initiated_by AS "initiatedBy",
           COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate"
    FROM runs WHERE id = ${runId}
  `);
  const row = result.rows[0];
  if (!row) return null;
  return {
    runId: row.runId,
    projectId: row.projectId,
    kind: row.kind as RunKind,
    toolId: row.toolId,
    status: row.status as RunStatus,
    manifest: row.manifest ?? {},
    initiatedBy: row.initiatedBy,
    creditDate: row.creditDate,
  };
}

/**
 * Дописать run-scoped результат шага в manifest (например, sitemap-аудит).
 * Отдельной таблицы для tool-результатов §5.2 не предусматривает.
 */
export async function updateRunManifest(
  db: Database,
  runId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await db.execute(sql`
    UPDATE runs
    SET manifest = manifest || ${JSON.stringify(patch)}::jsonb
    WHERE id = ${runId}
  `);
}

/**
 * Атомарно дописывает элемент в массив `manifest.<key>`.
 *
 * Нужен multi-unit обработчикам (SERP: одна unit-джоба на запрос): обычный
 * `updateRunManifest` заменяет ключ целиком, и параллельные unit-джобы теряли бы
 * результаты друг друга. `jsonb_set` выполняется в одном UPDATE, поэтому
 * конкурирующие записи сериализуются на строке runs.
 */
export async function appendRunManifestItem(
  db: Database,
  runId: string,
  key: string,
  item: unknown,
): Promise<void> {
  await db.execute(sql`
    UPDATE runs
    SET manifest = jsonb_set(
      coalesce(manifest, '{}'::jsonb),
      ARRAY[${key}]::text[],
      coalesce(manifest -> ${key}, '[]'::jsonb) || ${JSON.stringify(item)}::jsonb,
      true
    )
    WHERE id = ${runId}
  `);
}

/** Проверка marker через узкий broker доступна worker без tenant GUC. */
export async function isJobCancelRequested(db: Database, jobId: string): Promise<boolean> {
  const result = await db.execute<{ cancelRequested: boolean }>(sql`
    SELECT public.broker_is_job_cancel_requested(${jobId}) AS "cancelRequested"
  `);
  return result.rows[0]?.cancelRequested ?? false;
}

/**
 * Отпустить лок без терминала: джоба возвращается в очередь и будет подхвачена
 * (в т.ч. другим worker-ом после graceful shutdown).
 */
export async function releaseJobLock(
  db: Database,
  jobId: string,
  workerId: string,
  attempts: number,
): Promise<void> {
  await db.execute(sql`
    UPDATE jobs
    SET status = 'queued',
        locked_by = NULL,
        locked_at = NULL,
        heartbeat_at = NULL,
        available_at = now(),
        updated_at = now()
    WHERE id = ${jobId}
      AND locked_by = ${workerId}
      AND attempts = ${attempts}
      AND status IN ('running', 'paused')
  `);
}

type DependentJob = {
  id: string;
  costEstimate: number;
  creditsSettled: boolean;
};

async function lockDependentJobs(
  tx: Database,
  runId: string,
  failedJobId: string,
): Promise<DependentJob[]> {
  const result = await tx.execute<DependentJob>(sql`
    WITH RECURSIVE dependents(id) AS (
      SELECT j.id::text
      FROM jobs j
      WHERE j.run_id = ${runId}
        AND j.id <> ${failedJobId}
        AND j.depends_on @> jsonb_build_array(${failedJobId}::text)
      UNION
      SELECT j.id::text
      FROM jobs j
      JOIN dependents d ON j.depends_on @> jsonb_build_array(d.id)
      WHERE j.run_id = ${runId}
        AND j.id <> ${failedJobId}
    )
    SELECT j.id, j.cost_estimate AS "costEstimate",
           j.credits_settled AS "creditsSettled"
    FROM jobs j
    JOIN dependents d ON d.id::uuid = j.id
    WHERE j.status IN ('queued', 'paused', 'running')
    ORDER BY j.created_at, j.id
    FOR UPDATE OF j
  `);
  return result.rows;
}

async function failLockedDependentJobs(
  tx: Database,
  run: LockedRun,
  dependents: DependentJob[],
): Promise<string[]> {
  const failed: string[] = [];
  for (const dependent of dependents) {
    await tx.execute(sql`
      UPDATE jobs
      SET status = 'failed',
          error_class = 'dependency_failed',
          last_error = 'Зависимая задача завершилась с ошибкой',
          locked_by = NULL,
          locked_at = NULL,
          heartbeat_at = NULL,
          cancel_requested = true,
          updated_at = now()
      WHERE id = ${dependent.id}
    `);
    await settleLockedJobCredits(tx, run, dependent, 0, "dependency_failed");
    failed.push(dependent.id);
  }
  return failed;
}

/**
 * Зависимые unit-джобы терминально упавшей джобы → failed(dependency_failed)
 * с возвратом их резерва (§14: политика dependency_failed = refund).
 */
export async function failDependentJobs(
  db: Database,
  runId: string,
  failedJobId: string,
): Promise<string[]> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const run = await lockVisibleRun(tx, runId);
    const dependents = await lockDependentJobs(tx, runId, failedJobId);
    const failed = await failLockedDependentJobs(tx, run, dependents);
    await recomputeRunStatusInTransaction(tx, runId);
    return failed;
  });
}

export type FinalizeStatus = "done" | "failed" | "dead" | "cancelled";

export interface FinalizeUnitInput {
  jobId: string;
  /** Владелец lease из claimed job; обязателен для worker-финализации. */
  workerId?: string;
  /** Номер попытки из claimed job; проверяется вместе с workerId. */
  attempts?: number;
  status: FinalizeStatus;
  errorClass?: ErrorClassCode | null;
  completeness?: number | null;
  browserSeconds?: number | null;
  captchaTimeoutSeconds?: number | null;
  /** Redacted-сообщение для UI; detail — только в админ-лог. */
  lastError?: string | null;
  lastErrorDetail?: string | null;
}

export interface FinalizeUnitResult {
  terminal: boolean;
  retried: boolean;
  status: FinalizeStatus;
  completeness: number;
  spend: number;
  refund: number;
}

export interface LockedRun {
  id: string;
  initiatedBy: string;
  creditDate: string;
  status: RunStatus;
  cancelRequested: boolean;
  manifest: Record<string, unknown>;
  projectId: string | null;
}

export type LockedJob = {
  id: string;
  runId: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  maxAttempts: number;
  costEstimate: number;
  errorClass: ErrorClassCode | null;
  lockedBy: string | null;
  creditsSettled: boolean;
  completeness: number | null;
};

async function lockVisibleRun(tx: Database, runId: string): Promise<LockedRun> {
  const result = await tx.execute<{
    id: string;
    initiatedBy: string;
    creditDate: string;
    status: string;
    cancelRequested: boolean;
    manifest: Record<string, unknown> | null;
    projectId: string | null;
  }>(sql`
    SELECT id, initiated_by AS "initiatedBy",
           COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate",
           status, cancel_requested AS "cancelRequested", manifest, project_id AS "projectId"
    FROM runs WHERE id = ${runId}
    FOR UPDATE
  `);
  const row = result.rows[0];
  if (!row) throw new EnqueueValidationError("Run not found");
  return {
    ...row,
    status: row.status as RunStatus,
    manifest: row.manifest ?? {},
  };
}

export async function lockVisibleJobWithRun(tx: Database, jobId: string): Promise<{ run: LockedRun; job: LockedJob }> {
  // jobs is broker state without RLS. The RLS-protected runs side of this join
  // must be visible and is the first row lock taken by this mutation.
  const owner = await tx.execute<{
    id: string;
    initiatedBy: string;
    creditDate: string;
    status: string;
    cancelRequested: boolean;
    manifest: Record<string, unknown> | null;
    projectId: string | null;
  }>(sql`
    SELECT r.id, r.initiated_by AS "initiatedBy",
           COALESCE(r.manifest->>'creditDate', to_char(r.created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate",
           r.status, r.cancel_requested AS "cancelRequested", r.manifest, r.project_id AS "projectId"
    FROM runs r
    JOIN jobs j ON j.run_id = r.id
    WHERE j.id = ${jobId}
    FOR UPDATE OF r
  `);
  const runRow = owner.rows[0];
  if (!runRow) throw new EnqueueValidationError("Job not found");
  const run: LockedRun = {
    ...runRow,
    status: runRow.status as RunStatus,
    manifest: runRow.manifest ?? {},
  };
  const result = await tx.execute<LockedJob>(sql`
    SELECT id, run_id AS "runId", kind, payload, lane, method, unit_index AS "unitIndex",
           attempts, max_attempts AS "maxAttempts", cost_estimate AS "costEstimate",
           error_class AS "errorClass", locked_by AS "lockedBy", status,
           credits_settled AS "creditsSettled", completeness
    FROM jobs WHERE id = ${jobId} AND run_id = ${run.id} FOR UPDATE
  `);
  const job = result.rows[0];
  if (!job) throw new EnqueueValidationError("Job not found");
  return { run, job };
}

export async function settleLockedJobCredits(
  tx: Database,
  run: LockedRun,
  job: Pick<LockedJob, "id" | "costEstimate" | "creditsSettled">,
  spend: number,
  reason: string,
): Promise<void> {
  if (job.creditsSettled) return;
  const cost = Number(job.costEstimate);
  if (cost > 0) {
    await settleUnitCredits(tx, {
      userId: run.initiatedBy,
      runId: run.id,
      unitCost: cost,
      spend,
      date: run.creditDate,
      reason,
    });
  }
  await tx.execute(sql`
    UPDATE jobs SET credits_settled = true, updated_at = now()
    WHERE id = ${job.id} AND credits_settled = false
  `);
}

type PipelineChild = {
  id: string;
  unitIndex: number | null;
  kind: string;
  idempotencyKey: string;
  status: string;
  costEstimate: number;
  creditsSettled: boolean;
  errorClass: ErrorClassCode | null;
  completeness: number | null;
};

function validatePipelineChildren(
  run: LockedRun,
  job: LockedJob,
  children: PipelineChild[],
): { plan: FrozenPipelinePlan; representedCost: number; complete: boolean } {
  const parsedPlan = frozenPipelinePlanSchema.safeParse(job.payload.plan ?? run.manifest.pipelinePlan);
  if (!parsedPlan.success) throw new EnqueueValidationError("pipeline_orchestrator requires a valid frozen plan");
  const plan = parsedPlan.data;
  if (plan.context.projectId !== run.projectId || Number(job.costEstimate) !== plan.creditsTotal) {
    throw new EnqueueValidationError("pipeline_orchestrator does not match frozen plan");
  }
  const childByIndex = new Map<number, PipelineChild>();
  let representedCost = 0;
  for (const child of children) {
    if (child.unitIndex === null || childByIndex.has(child.unitIndex)) {
      throw new EnqueueValidationError("Pipeline plan contains duplicate unit positions");
    }
    const planned = plan.units[child.unitIndex];
    const expectedKey = planned?.idempotencyKey
      ?? buildIdempotencyKey({ runId: run.id, kind: planned?.kind ?? child.kind, unitIndex: child.unitIndex });
    if (!planned || child.kind !== planned.kind || child.idempotencyKey !== expectedKey
      || Number(child.costEstimate) !== planned.costEstimate) {
      throw new EnqueueValidationError("Pipeline plan child does not match frozen plan");
    }
    childByIndex.set(child.unitIndex, child);
    representedCost += Number(child.costEstimate);
  }
  return {
    plan,
    representedCost,
    complete: plan.units.every((_unit, index) => childByIndex.has(index)),
  };
}

async function cleanupPipelineChildren(
  tx: Database,
  run: LockedRun,
  children: PipelineChild[],
  plan: FrozenPipelinePlan,
  representedCost: number,
  finalStatus: "cancelled" | "failed",
  immediateStatuses: readonly string[],
): Promise<void> {
  const cleanupStatus = finalStatus === "cancelled" ? "cancelled" : "failed";
  const cleanupError = finalStatus === "cancelled" ? "cancelled" : "dependency_failed";
  const cleanupReason = finalStatus === "cancelled" ? "cancelled" : "dependency_failed";
  const unrepresented = Math.round(Math.max(0, plan.creditsTotal - representedCost) * 10_000) / 10_000;
  if (unrepresented > 0) {
    await releaseRunReserve(tx, {
      userId: run.initiatedBy,
      runId: run.id,
      amount: unrepresented,
      date: run.creditDate,
      reason: cleanupReason,
    });
  }
  for (const child of children) {
    if (immediateStatuses.includes(child.status)) {
      await tx.execute(sql`
        UPDATE jobs
        SET status = ${cleanupStatus},
            error_class = ${cleanupError},
            last_error = ${finalStatus === "cancelled" ? "Запуск отменён" : "Оркестратор пайплайна завершился ошибкой"},
            locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
            cancel_requested = true, updated_at = now()
        WHERE id = ${child.id}
      `);
      await settleLockedJobCredits(tx, run, child, 0, cleanupReason);
    } else if (!child.creditsSettled && !["queued", "paused", "running"].includes(child.status)) {
      const childError = child.status === "cancelled"
        ? "cancelled"
        : child.status === "done" ? null : (child.errorClass ?? "unknown");
      const childSpend = computeSpend({
        errorClass: childError,
        costPerUnit: Number(child.costEstimate),
        completeness: child.completeness === null ? null : Number(child.completeness),
      });
      await settleLockedJobCredits(
        tx,
        run,
        child,
        childSpend.spend,
        child.status === "done" ? "unit_done" : (childError ?? "unit"),
      );
    }
  }
}

function staleFinalization(status: FinalizeStatus): FinalizeUnitResult {
  return {
    terminal: false,
    retried: false,
    status,
    completeness: 0,
    spend: 0,
    refund: 0,
  };
}

function terminalFinalization(status: FinalizeStatus): FinalizeUnitResult {
  return {
    terminal: true,
    retried: false,
    status,
    completeness: 0,
    spend: 0,
    refund: 0,
  };
}

export async function finalizeUnit(
  db: Database,
  input: FinalizeUnitInput,
): Promise<FinalizeUnitResult> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const { run, job } = await lockVisibleJobWithRun(tx, input.jobId);

    // Worker обязан предъявить оба токена текущего lease. Trusted internal callers
    // могут сознательно опустить оба поля и сохранить старую семантику финализации.
    if (input.workerId !== undefined || input.attempts !== undefined) {
      const currentLease = ["running", "paused"].includes(job.status)
        && job.lockedBy !== null
        && input.workerId !== undefined
        && input.attempts !== undefined
        && job.lockedBy === input.workerId
        && job.attempts === input.attempts;
      if (!currentLease) return staleFinalization(input.status);
    }

    if (["done", "failed", "cancelled"].includes(job.status)
      || (job.status === "dead" && job.creditsSettled)) {
      return terminalFinalization(job.status as FinalizeStatus);
    }
    if (!["running", "paused", "dead"].includes(job.status)) {
      return staleFinalization(input.status);
    }

    const requestedStatus = run.cancelRequested ? "cancelled" : input.status;
    const errorClass = requestedStatus === "cancelled" ? "cancelled" : input.errorClass ?? job.errorClass ?? null;
    const retryable = errorClass ? errorClassDefinition(errorClass).retryable : false;
    const terminal = job.status === "dead"
      || requestedStatus !== "failed"
      || !retryable
      || job.attempts >= job.maxAttempts;

    if (!terminal) {
      const backoffSeconds = Math.min(300, 5 * 2 ** Math.max(0, job.attempts));
      const jitter = Math.floor(Math.random() * 5);
      await tx.execute(sql`
        UPDATE jobs
        SET status = 'queued',
            locked_by = NULL,
            locked_at = NULL,
            heartbeat_at = NULL,
            error_class = ${errorClass},
            last_error = ${input.lastError ?? userMessageFor(errorClass ?? "unknown")},
            last_error_detail = ${input.lastErrorDetail ?? null},
            available_at = now() + (${backoffSeconds + jitter} || ' seconds')::interval,
            updated_at = now()
        WHERE id = ${input.jobId}
      `);
      return {
        terminal: false,
        retried: true,
        status: "failed",
        completeness: 0,
        spend: 0,
        refund: 0,
      };
    }

    // Исчерпаны попытки → DLQ (dead), отдельно от failed по бизнес-причине (§6).
    const finalStatus: FinalizeStatus =
      requestedStatus === "failed" && (job.status === "dead" || job.attempts >= job.maxAttempts)
        ? "dead" : requestedStatus;

    const spendResult = requestedStatus === "cancelled"
      // Кооперативная отмена: durable marker run.cancel_requested перекрывает даже
      // успешный результат рабочего — списываем ноль и возвращаем полный резерв.
      // Caller's completeness не учитывается: класс cancelled задаёт нулевую полноту.
      ? computeSpend({
          errorClass: "cancelled",
          costPerUnit: Number(job.costEstimate),
        })
      : computeSpend({
          errorClass: requestedStatus === "done" ? null : errorClass,
          costPerUnit: Number(job.costEstimate),
          completeness: input.completeness ?? job.completeness ?? null,
          browserSeconds: input.browserSeconds ?? null,
          captchaTimeoutSeconds: input.captchaTimeoutSeconds ?? null,
        });
    const settlementReason = requestedStatus === "done"
      ? "unit_done"
      : (errorClass ?? (finalStatus === "cancelled" ? "cancelled" : "unit"));

    // Lock the dependency closure before any credit mutation. Pipeline
    // orchestrators own their materialized children through the frozen-plan
    // cleanup below and must not settle those units a second time.
    const dependents = (finalStatus === "failed" || finalStatus === "dead")
      && job.kind !== "pipeline_orchestrator"
      ? await lockDependentJobs(tx, run.id, job.id)
      : [];

    if (job.kind === "pipeline_orchestrator") {
      const childrenResult = await tx.execute<PipelineChild>(sql`
        SELECT id, unit_index AS "unitIndex", kind, idempotency_key AS "idempotencyKey",
               status, cost_estimate AS "costEstimate", credits_settled AS "creditsSettled",
               error_class AS "errorClass", completeness
        FROM jobs
        WHERE run_id = ${run.id} AND id <> ${job.id} AND unit_index IS NOT NULL
        ORDER BY unit_index, id
        FOR UPDATE
      `);
      const children = childrenResult.rows;
      const { plan, representedCost, complete } = validatePipelineChildren(run, job, children);

      if (finalStatus === "done") {
        if (!complete) throw new EnqueueValidationError("Pipeline plan jobs are incomplete");
        // The shared reserve is now accounted for by the immutable child units.
        await tx.execute(sql`UPDATE jobs SET credits_settled = true WHERE id = ${job.id}`);
      } else if (children.length === 0) {
        // Enqueue failed before any child became visible: this unit still owns
        // the entire reserve and follows the normal terminal spend policy.
        await settleLockedJobCredits(tx, run, job, spendResult.spend, settlementReason);
      } else {
        await cleanupPipelineChildren(
          tx,
          run,
          children,
          plan,
          representedCost,
          finalStatus === "cancelled" ? "cancelled" : "failed",
          ["queued", "paused", "running"],
        );
        await tx.execute(sql`UPDATE jobs SET credits_settled = true WHERE id = ${job.id}`);
      }
    } else {
      await settleLockedJobCredits(tx, run, job, spendResult.spend, settlementReason);
    }

    await tx
      .update(jobs)
      .set({
        status: finalStatus,
        completeness: spendResult.completeness,
        errorClass: requestedStatus === "done" ? null : errorClass,
        lastError: requestedStatus === "done"
          ? null
          : requestedStatus === "cancelled" ? "Запуск отменён"
          : (input.lastError ?? (errorClass ? userMessageFor(errorClass) : "Ошибка выполнения")),
        lastErrorDetail: requestedStatus === "cancelled" ? null : input.lastErrorDetail ?? null,
        creditsSettled: true,
        lockedBy: null,
        lockedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, input.jobId));

    if (dependents.length > 0) {
      await failLockedDependentJobs(tx, run, dependents);
    }

    await recomputeRunStatusInTransaction(tx, job.runId);

    return {
      terminal: true,
      retried: false,
      status: finalStatus,
      completeness: spendResult.completeness,
      spend: job.kind === "pipeline_orchestrator" ? 0 : spendResult.spend,
      refund: job.kind === "pipeline_orchestrator" ? 0 : spendResult.refund,
    };
  });
}

/** Пересчитать агрегат в уже открытой транзакции, без вложенного savepoint. */
export async function recomputeRunStatusInTransaction(tx: Database, runId: string): Promise<RunStatus> {
  const lockedRun = await tx.execute<{ id: string }>(sql`
    SELECT id FROM runs WHERE id = ${runId} FOR UPDATE
  `);
  if (!lockedRun.rows[0]) return "queued";

  const counts = await tx.execute<{
    running: string;
    paused: string;
    queued: string;
    done: string;
    failed: string;
    cancelled: string;
    total: string;
  }>(sql`
    SELECT
      count(*) FILTER (WHERE status = 'running')::text AS running,
      count(*) FILTER (WHERE status = 'paused')::text AS paused,
      count(*) FILTER (WHERE status = 'queued')::text AS queued,
      count(*) FILTER (WHERE status = 'done')::text AS done,
      count(*) FILTER (WHERE status IN ('failed', 'dead'))::text AS failed,
      count(*) FILTER (WHERE status = 'cancelled')::text AS cancelled,
      count(*)::text AS total
    FROM jobs WHERE run_id = ${runId}
  `);
  const row = counts.rows[0];
  if (!row) return "queued";

  const running = Number(row.running);
  const paused = Number(row.paused);
  const queued = Number(row.queued);
  const done = Number(row.done);
  const failed = Number(row.failed);
  const cancelled = Number(row.cancelled);
  const total = Number(row.total);

  let status: RunStatus;
  if (running > 0) status = "running";
  else if (paused > 0) status = "paused";
  else if (queued > 0) status = "running";
  else if (total === 0) status = "done";
  else if (cancelled === total) status = "cancelled";
  else if (failed > 0 && done + cancelled === 0) status = "failed";
  else if (failed > 0 || cancelled > 0) status = "partial";
  else status = "done";

  const terminal = status === "done" || status === "failed" || status === "partial" || status === "cancelled";

  await tx.execute(sql`
    UPDATE runs
    SET status = ${status},
        finished_at = CASE WHEN ${terminal} THEN COALESCE(finished_at, now()) ELSE NULL END
    WHERE id = ${runId}
  `);

  return status;
}

/** Standalone aggregate refresh; opens its own transaction. */
export async function recomputeRunStatus(db: Database, runId: string): Promise<RunStatus> {
  return db.transaction(async (txc) =>
    recomputeRunStatusInTransaction(txc as unknown as Database, runId),
  );
}

/** Каскадная отмена (§4, §6): queued/paused → cancelled сразу, running → cooperative. */
export async function requestRunCancel(db: Database, runId: string): Promise<{ cancelled: number }> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const run = await lockVisibleRun(tx, runId);
    if (isTerminalRunStatus(run.status)) return { cancelled: 0 };
    await tx.execute(sql`UPDATE runs SET cancel_requested = true, updated_at = now() WHERE id = ${runId}`);
    const result = await tx.execute<LockedJob & { unitIndex: number | null; idempotencyKey: string }>(sql`
      SELECT id, run_id AS "runId", kind, payload, status,
             attempts, max_attempts AS "maxAttempts", cost_estimate AS "costEstimate",
             error_class AS "errorClass", locked_by AS "lockedBy",
             credits_settled AS "creditsSettled", completeness,
             unit_index AS "unitIndex", idempotency_key AS "idempotencyKey"
      FROM jobs
      WHERE run_id = ${runId}
      ORDER BY CASE WHEN kind = 'pipeline_orchestrator' THEN 0 ELSE 1 END, unit_index, id
      FOR UPDATE
    `);
    const rows = result.rows;

    for (const job of rows) {
      if (job.status !== "running") continue;
      await tx.execute(sql`
        UPDATE jobs SET cancel_requested = true, updated_at = now()
        WHERE id = ${job.id}
      `);
    }

    const handledJobs = new Set<string>();
    let cancelled = 0;
    const orchestrators = rows.filter((job) => job.kind === "pipeline_orchestrator");
    if (orchestrators.length > 1) throw new EnqueueValidationError("Run contains multiple pipeline orchestrators");

    for (const orchestrator of orchestrators) {
      if (!["queued", "paused"].includes(orchestrator.status)) continue;
      const children = rows.filter((job) => job.id !== orchestrator.id && job.unitIndex !== null);
      if (children.length === 0) {
        await tx.execute(sql`
          UPDATE jobs
          SET status = ${"cancelled"}, error_class = ${"cancelled"}, last_error = ${"Запуск отменён"},
              locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
              cancel_requested = true, updated_at = now()
          WHERE id = ${orchestrator.id}
        `);
        await settleLockedJobCredits(tx, run, orchestrator, 0, "cancelled");
      } else {
        const { plan, representedCost } = validatePipelineChildren(run, orchestrator, children);
        await cleanupPipelineChildren(
          tx,
          run,
          children,
          plan,
          representedCost,
          "cancelled",
          ["queued", "paused"],
        );
        await tx.execute(sql`
          UPDATE jobs
          SET status = ${"cancelled"}, error_class = ${"cancelled"}, last_error = ${"Запуск отменён"},
              locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
              cancel_requested = true, credits_settled = true, updated_at = now()
          WHERE id = ${orchestrator.id}
        `);
        for (const child of children) {
          if (["queued", "paused"].includes(child.status)) {
            handledJobs.add(child.id);
            cancelled += 1;
          }
        }
      }
      handledJobs.add(orchestrator.id);
      cancelled += 1;
    }

    for (const job of rows) {
      if (handledJobs.has(job.id) || !["queued", "paused"].includes(job.status)) continue;
      await tx.execute(sql`
        UPDATE jobs
        SET status = ${"cancelled"}, error_class = ${"cancelled"}, last_error = ${"Запуск отменён"},
            locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
            cancel_requested = true, updated_at = now()
        WHERE id = ${job.id}
      `);
      await settleLockedJobCredits(tx, run, job, 0, "cancelled");
      cancelled += 1;
    }

    await recomputeRunStatusInTransaction(tx, runId);
    return { cancelled };
  });
}

export { CreditsExhaustedError };
