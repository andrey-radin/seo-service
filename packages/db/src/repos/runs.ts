import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  computeSpend,
  errorClassDefinition,
  estimateRunCost,
  enqueueRunSchema,
  idempotencyKey as buildIdempotencyKey,
  resolveLane,
  resolveMethodAtEnqueue,
  chunkArray,
  chunkSizeFor,
  userMessageFor,
  type EnqueueRunInput,
  type ErrorClassCode,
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
  AcceptanceRequiredError,
  assertAcceptances,
  requiredAcceptances,
} from "./acceptances";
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
  ]);
  if (!needsMethod.has(unit.kind)) {
    return { method: unit.method ?? null, degradation: null };
  }

  if (unit.method === "cloud" || unit.method === "browser") {
    return { method: unit.method, degradation: null };
  }

  const engine = (unit.payload.engine as "yandex" | "google" | undefined) ?? "yandex";
  const requested = run.method ?? "auto";

  const resolved = resolveMethodAtEnqueue({
    method: requested,
    engine,
    hasCloudKey: deps.cloudSearchAvailable,
    cloudBudgetAvailable: deps.cloudSearchAvailable,
    browserAvailable: true,
  });

  if (!resolved.method) {
    throw new EnqueueValidationError(`No collection method available for ${unit.kind} (${engine})`);
  }
  return {
    method: resolved.method,
    degradation: resolved.degraded ? `serp_method_degraded:${resolved.degraded}` : null,
  };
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

  // 1) Нейро-сессия резолвится ДО создания run (без fallback, без автосоздания).
  //    Движков в запуске может быть несколько (§13.3: prompt × engine), поэтому
  //    сессия резолвится на unit: у каждого neuro_check свой `neuroEngine`.
  const neuroSessionByEngine = new Map<string, string>();
  let neuroSessionScope: "project" | "workspace" | undefined;
  const needsNeuroSession =
    parsed.kind === "neuro" || parsed.units.some((unit) => unit.kind === "neuro_check");
  if (needsNeuroSession) {
    const engines = new Set<string>();
    for (const unit of parsed.units) {
      if (parsed.kind !== "neuro" && unit.kind !== "neuro_check") continue;
      const engine = unit.neuroEngine ?? parsed.neuroEngine;
      if (!engine) {
        throw new EnqueueValidationError("neuroEngine is required for neuro checks");
      }
      engines.add(engine);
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

  // 2) Acceptances: единая точка контроля.
  const resolvedMethods = parsed.units.map((unit) => resolveUnitMethod(unit, parsed, deps));
  const runMethod =
    resolvedMethods.find((entry) => entry.method !== null)?.method ??
    (parsed.method === "browser" ? "browser" : parsed.method === "cloud" ? "cloud" : undefined);

  const required = requiredAcceptances({
    kind: parsed.kind,
    units: parsed.units.map((unit) => ({
      kind: unit.kind,
      wordstatSource: unit.laneContext?.wordstatSource,
    })),
    method: runMethod,
    neuroSessionScope,
  });
  await assertAcceptances(db, actor.userId, required);

  for (const entry of resolvedMethods) {
    if (entry.degradation) degradations.push(entry.degradation);
  }

  // 3) Смета и резерв (одна транзакция на резерв).
  const estimate = estimateRunCost(parsed.units);
  const runId = randomUUID();
  const creditDate = mskDate();

  const manifest: Record<string, unknown> = {
    ...parsed.manifest,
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

  // 4) Чанковая вставка unit-джоб: каждый чанк — своя транзакция (§6).
  const insertedIdsByIndex = new Map<number, string>();
  const insertedJobIds: string[] = [];
  const unitsWithIndex = parsed.units.map((unit, index) => ({ unit, index }));
  const strictestChunk = Math.min(
    ...parsed.units.map((unit) => chunkSizeFor(unit.kind, parsed.chunkSize ?? deps.chunkSizeOverride)),
    parsed.chunkSize ?? deps.chunkSizeOverride ?? 1000,
  );
  const chunkSize = Number.isFinite(strictestChunk) ? strictestChunk : 1000;
  const chunks = chunkArray(unitsWithIndex, Math.max(1, chunkSize));

  try {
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
        return {
          runId,
          kind: unit.kind,
          payload: {
            ...unit.payload,
            ...(unitSessionId ? { sessionId: unitSessionId } : {}),
          },
          lane,
          method,
          unitIndex: unit.unitIndex ?? index,
          dependsOn: null,
          idempotencyKey:
            unit.idempotencyKey ??
            buildIdempotencyKey({ runId, kind: unit.kind, unitIndex: unit.unitIndex ?? index }),
          status: "queued" as const,
          costEstimate: unit.costEstimate,
        };
      });

      await db.transaction(async (txc) => {
        const tx = txc as unknown as Database;
        const inserted = await tx
          .insert(jobs)
          .values(rows)
          .returning({ id: jobs.id, unitIndex: jobs.unitIndex });
        for (const row of inserted) {
          insertedJobIds.push(row.id);
          if (row.unitIndex !== null) insertedIdsByIndex.set(row.unitIndex, row.id);
        }
      });
    }

    // 5) depends_on: unit_index → job uuid (после вставки всех чанков).
    const dependentUnits = parsed.units
      .map((unit, index) => ({ unit, index }))
      .filter(({ unit }) => unit.dependsOn && unit.dependsOn.length > 0);
    for (const { unit, index } of dependentUnits) {
      const jobId = insertedIdsByIndex.get(unit.unitIndex ?? index);
      const dependsOnIds = (unit.dependsOn ?? [])
        .map((dependencyIndex) => insertedIdsByIndex.get(dependencyIndex))
        .filter((value): value is string => Boolean(value));
      if (jobId && dependsOnIds.length > 0) {
        await db.execute(sql`UPDATE jobs SET depends_on = ${JSON.stringify(dependsOnIds)}::jsonb WHERE id = ${jobId}`);
      }
    }
  } catch (error) {
    // Чанк не вставился: run failed(chunk_insert_failed), остатки не ставим,
    // уже вставленные unit-джобы отменяем с полным возвратом (§6, §14).
    await db.transaction(async (txc) => {
      const tx = txc as unknown as Database;
      await tx
        .update(jobs)
        .set({ status: "cancelled", cancelRequested: true, updatedAt: new Date() })
        .where(and(eq(jobs.runId, runId), sql`${jobs.status} IN ('queued', 'paused')`));
      await tx
        .update(jobs)
        .set({ cancelRequested: true })
        .where(and(eq(jobs.runId, runId), eq(jobs.status, "running")));
      await tx
        .update(runs)
        .set({
          status: "failed",
          finishedAt: new Date(),
          degradations: [...degradations, "chunk_insert_failed"],
        })
        .where(eq(runs.id, runId));
      await releaseRunReserve(tx, {
        userId: actor.userId,
        runId,
        amount: estimate.creditsTotal,
        reason: "chunk_insert_failed",
        date: creditDate,
      });
    });
    throw new EnqueueValidationError(
      `Запуск не удалось поставить полностью: вставлено ${insertedJobIds.length} из ${parsed.units.length}. ${
        error instanceof Error ? error.message : "unknown"
      }`,
    );
  }

  return {
    runId,
    unitCount: parsed.units.length,
    chunks: chunks.length,
    creditsReserved: estimate.creditsTotal,
    degradations,
  };
}

/** Внутренний API оркестратора пайплайна (§15.0). Вызывать только из pipeline_orchestrator. */
export interface EnqueueUnitParams {
  runId: string;
  kind: JobKind;
  lane?: Lane;
  payload: Record<string, unknown>;
  unitIndex?: number;
  dependsOn?: string[];
  idempotencyKey: string;
  method?: "cloud" | "browser";
  /** Контекст lane из плана пайплайна (нужен для acceptances: wordstat_tos). */
  laneContext?: { wordstatSource?: "cloud" | "agent" };
  costEstimate: number;
  actorUserId: string;
  dailyCreditLimit: number;
  creditDate: string;
  /**
   * false — юнит входит в уже зарезервированную смету пайплайна (§6: резерв
   * общий per-run), повторный reserve не создаётся.
   */
  reserveCredits?: boolean;
}

/** Значение строкового поля манифеста (манифест — свободный JSON). */
function manifestString(manifest: Record<string, unknown>, key: string): string | undefined {
  const value = manifest[key];
  return typeof value === "string" ? value : undefined;
}

export async function enqueueUnit(db: Database, params: EnqueueUnitParams): Promise<string> {
  const runRows = await db.select().from(runs).where(eq(runs.id, params.runId)).limit(1);
  const run = runRows[0];
  if (!run) throw new EnqueueValidationError("Run not found");
  if (run.status === "cancelled" || run.status === "failed" || run.status === "done") {
    throw new EnqueueValidationError(`Run is terminal (${run.status})`);
  }

  // Acceptances (§25): вторая точка контроля. Оркестратор ставит unit-джобы
  // после enqueueRun, но прямой вызов тоже обязан упереться в согласия —
  // иначе llm/serp/wordstat-шаги обходят проверку.
  const runScope = manifestString(run.manifest, "neuroSessionScope");
  const required = requiredAcceptances({
    kind: "pipeline",
    units: [{ kind: params.kind, wordstatSource: params.laneContext?.wordstatSource }],
    method: params.method,
    neuroSessionScope: runScope === "workspace" || runScope === "project" ? runScope : undefined,
  });
  await assertAcceptances(db, params.actorUserId, required);

  const lane = params.lane ?? resolveLane(params.kind, { method: params.method });

  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    if (params.costEstimate > 0 && params.reserveCredits !== false) {
      await reserveCredits(tx, {
        userId: params.actorUserId,
        runId: params.runId,
        amount: params.costEstimate,
        dailyLimit: params.dailyCreditLimit,
        date: params.creditDate,
      });
      await tx
        .update(runs)
        .set({ creditsReserved: sql`${runs.creditsReserved} + ${params.costEstimate}::numeric` })
        .where(eq(runs.id, params.runId));
    }

    const inserted = await tx
      .insert(jobs)
      .values({
        runId: params.runId,
        kind: params.kind,
        payload: params.payload,
        lane,
        method: params.method ?? null,
        unitIndex: params.unitIndex ?? null,
        dependsOn: params.dependsOn ?? null,
        idempotencyKey: params.idempotencyKey,
        status: "queued",
        costEstimate: params.costEstimate,
      })
      .returning({ id: jobs.id });
    return inserted[0]!.id;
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
    WITH candidate AS (
      SELECT j.id
      FROM jobs j
      JOIN runs r ON r.id = j.run_id
      WHERE j.status = 'queued'
        AND j.lane = ${input.lane}
        AND j.available_at <= now()
        AND j.attempts < j.max_attempts
        AND r.status IN ('queued', 'running')
        AND (
          j.depends_on IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(j.depends_on) AS dep(id)
            JOIN jobs d ON d.id = dep.id::uuid
            WHERE d.status <> 'done'
          )
        )
      ORDER BY j.created_at
      FOR UPDATE OF j SKIP LOCKED
      LIMIT ${input.limit}
    )
    UPDATE jobs j
    SET status = 'running',
        locked_by = ${input.workerId},
        locked_at = now(),
        heartbeat_at = now(),
        attempts = j.attempts + 1,
        updated_at = now()
    FROM candidate c
    WHERE j.id = c.id
    RETURNING j.id,
              j.run_id AS "runId",
              j.kind,
              j.payload,
              j.lane,
              j.method,
              j.unit_index AS "unitIndex",
              j.attempts,
              j.max_attempts AS "maxAttempts",
              j.cost_estimate AS "costEstimate"
  `);

  const claimed = result.rows.map((row) => ({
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

  if (claimed.length > 0) {
    const runIds = [...new Set(claimed.map((job) => job.runId))];
    await db.execute(sql`
      UPDATE runs
      SET status = 'running', started_at = COALESCE(started_at, now())
      WHERE id IN (${sql.join(runIds.map((id) => sql`${id}::uuid`), sql`, `)})
        AND status IN ('queued', 'running')
    `);
  }

  return claimed;
}

export async function heartbeatJob(db: Database, jobId: string, workerId: string): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET heartbeat_at = now()
    WHERE id = ${jobId} AND locked_by = ${workerId} AND status IN ('running', 'paused')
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
  const laneFilter = lane ? sql`AND lane = ${lane}` : sql``;
  const result = await db.execute<{ id: string; runId: string; died: boolean }>(sql`
    UPDATE jobs
    SET status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
        locked_by = NULL,
        locked_at = NULL,
        heartbeat_at = NULL,
        error_class = CASE WHEN attempts >= max_attempts THEN 'timeout' ELSE error_class END,
        last_error = CASE WHEN attempts >= max_attempts THEN 'Превышено время ожидания' ELSE last_error END,
        updated_at = now()
    WHERE status = 'running'
      AND heartbeat_at < now() - (${staleMinutes} || ' minutes')::interval
      ${laneFilter}
    RETURNING id, run_id AS "runId", (status = 'dead') AS died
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

/** Флаг кооперативной отмены: обработчик проверяет его между unit-of-work. */export async function isJobCancelRequested(db: Database, jobId: string): Promise<boolean> {
  const result = await db.execute<{ cancelRequested: boolean }>(sql`
    SELECT cancel_requested AS "cancelRequested" FROM jobs WHERE id = ${jobId}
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
): Promise<void> {
  await db.execute(sql`
    UPDATE jobs
    SET status = 'queued',
        locked_by = NULL,
        locked_at = NULL,
        heartbeat_at = NULL,
        available_at = now(),
        updated_at = now()
    WHERE id = ${jobId} AND locked_by = ${workerId} AND status IN ('running', 'paused')
  `);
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
  const failed = await db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const runResult = await tx.execute<{ initiatedBy: string; creditDate: string }>(sql`
      SELECT initiated_by AS "initiatedBy",
             COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate"
      FROM runs WHERE id = ${runId}
    `);
    const runRow = runResult.rows[0];

    const updated = await tx.execute<{ id: string; costEstimate: number }>(sql`
      UPDATE jobs
      SET status = 'failed',
          error_class = 'dependency_failed',
          last_error = 'Зависимая задача завершилась с ошибкой',
          locked_by = NULL,
          locked_at = NULL,
          heartbeat_at = NULL,
          updated_at = now()
      WHERE run_id = ${runId}
        AND status IN ('queued', 'paused')
        AND depends_on IS NOT NULL
        AND depends_on @> ${JSON.stringify([failedJobId])}::jsonb
      RETURNING id, cost_estimate AS "costEstimate"
    `);

    if (runRow) {
      for (const job of updated.rows) {
        const cost = Number(job.costEstimate);
        if (cost <= 0) continue;
        await tx.execute(sql`
          UPDATE credits SET reserved = GREATEST(0, reserved - ${cost}::numeric)
          WHERE user_id = ${runRow.initiatedBy} AND date = ${runRow.creditDate}
        `);
        await tx.execute(sql`
          INSERT INTO credit_ledger (user_id, run_id, delta, reason)
          VALUES (${runRow.initiatedBy}, ${runId}, ${cost}, 'refund:dependency_failed')
        `);
      }
    }

    return updated.rows.map((row) => row.id);
  });

  // Зависимые джобы не проходят finalizeUnit: без пересчёта run остался бы
  // «running» после того, как он фактически терминален (§6).
  if (failed.length > 0) await recomputeRunStatus(db, runId);

  return failed;
}

export type FinalizeStatus = "done" | "failed" | "dead" | "cancelled";

export interface FinalizeUnitInput {
  jobId: string;
  workerId?: string;
  status: FinalizeStatus;
  errorClass?: ErrorClassCode | null;
  completeness?: number | null;
  browserSeconds?: number | null;
  captchaTimeoutSeconds?: number | null;
  /** Redacted-сообщение для UI; detail — только в админ-лог. */
  lastError?: string | null;
  lastErrorDetail?: string | null;
  /**
   * Не трогать кредиты при терминале. Нужно оркестратору пайплайна: его резерв
   * покрывает unit-джобы шагов, и они освобождают/списывают свои части сами.
   */
  deferSettlement?: boolean;
}

export interface FinalizeUnitResult {
  terminal: boolean;
  retried: boolean;
  status: FinalizeStatus;
  completeness: number;
  spend: number;
  refund: number;
}

export async function finalizeUnit(
  db: Database,
  input: FinalizeUnitInput,
): Promise<FinalizeUnitResult> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;

    const jobResult = await tx.execute<{
      id: string;
      runId: string;
      status: string;
      attempts: number;
      maxAttempts: number;
      costEstimate: number;
      errorClass: string | null;
    }>(sql`
      SELECT id, run_id AS "runId", status, attempts, max_attempts AS "maxAttempts",
             cost_estimate AS "costEstimate", error_class AS "errorClass"
      FROM jobs WHERE id = ${input.jobId} FOR UPDATE
    `);
    const job = jobResult.rows[0];
    if (!job) throw new EnqueueValidationError("Job not found");
    if (!["running", "paused", "dead"].includes(job.status)) {
      return {
        terminal: true,
        retried: false,
        status: input.status,
        completeness: 0,
        spend: 0,
        refund: 0,
      };
    }

    const errorClass = input.errorClass ?? null;
    const retryable = errorClass ? errorClassDefinition(errorClass).retryable : false;
    const terminal = input.status !== "failed" || !retryable || job.attempts >= job.maxAttempts;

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
      input.status === "failed" && job.attempts >= job.maxAttempts ? "dead" : input.status;

    const spendResult = computeSpend({
      errorClass: input.status === "done" ? null : errorClass,
      costPerUnit: Number(job.costEstimate),
      completeness: input.completeness ?? null,
      browserSeconds: input.browserSeconds ?? null,
      captchaTimeoutSeconds: input.captchaTimeoutSeconds ?? null,
    });

    const runResult = !input.deferSettlement
      ? await tx.execute<{ initiatedBy: string; createdAt: string; creditDate: string }>(sql`
          SELECT initiated_by AS "initiatedBy", created_at AS "createdAt",
                 COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate"
          FROM runs WHERE id = ${job.runId}
        `)
      : null;
    const runRow = runResult?.rows[0];

    if (!input.deferSettlement) {
      if (runRow && spendResult.spend > 0) {
        await settleUnitCredits(tx, {
          userId: runRow.initiatedBy,
          runId: job.runId,
          unitCost: Number(job.costEstimate),
          spend: spendResult.spend,
          date: runRow.creditDate,
          reason: input.status === "done" ? "unit_done" : (errorClass ?? "unit"),
        });
      } else if (runRow) {
        // Нулевое списание: освобождаем резерв unit без ledger-записи spend.
        await tx.execute(sql`
          UPDATE credits SET reserved = GREATEST(0, reserved - ${Number(job.costEstimate)}::numeric)
          WHERE user_id = ${runRow.initiatedBy} AND date = ${runRow.creditDate}
        `);
      }
    }

    await tx
      .update(jobs)
      .set({
        status: finalStatus,
        completeness: spendResult.completeness,
        errorClass: input.status === "done" ? null : errorClass,
        lastError:
          input.status === "done"
            ? null
            : (input.lastError ?? (errorClass ? userMessageFor(errorClass) : "Ошибка выполнения")),
        lastErrorDetail: input.lastErrorDetail ?? null,
        lockedBy: null,
        lockedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, input.jobId));

    await recomputeRunStatus(tx, job.runId);

    return {
      terminal: true,
      retried: false,
      status: finalStatus,
      completeness: spendResult.completeness,
      spend: spendResult.spend,
      refund: spendResult.refund,
    };
  });
}

export async function recomputeRunStatus(db: Database, runId: string): Promise<RunStatus> {
  const counts = await db.execute<{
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

  await db.execute(sql`
    UPDATE runs
    SET status = ${status},
        finished_at = CASE WHEN ${terminal} THEN COALESCE(finished_at, now()) ELSE NULL END
    WHERE id = ${runId}
  `);

  return status;
}

/** Каскадная отмена (§4, §6): queued/paused → cancelled сразу, running → cooperative. */
export async function requestRunCancel(db: Database, runId: string): Promise<{ cancelled: number }> {
  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    await tx
      .update(jobs)
      .set({ cancelRequested: true, updatedAt: new Date() })
      .where(and(eq(jobs.runId, runId), eq(jobs.status, "running")));

    const cancelled = await tx
      .update(jobs)
      .set({ status: "cancelled", cancelRequested: true, updatedAt: new Date() })
      .where(and(eq(jobs.runId, runId), sql`${jobs.status} IN ('queued', 'paused')`))
      .returning({ id: jobs.id, costEstimate: jobs.costEstimate });

    // Возврат резерва по факту терминала каждого отменённого unit.
    const runResult = await tx.execute<{ initiatedBy: string; creditDate: string }>(sql`
      SELECT initiated_by AS "initiatedBy",
             COALESCE(manifest->>'creditDate', to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) AS "creditDate"
      FROM runs WHERE id = ${runId}
    `);
    const runRow = runResult.rows[0];
    if (runRow) {
      for (const job of cancelled) {
        const cost = Number(job.costEstimate);
        if (cost <= 0) continue;
        await tx.execute(sql`
          UPDATE credits SET reserved = GREATEST(0, reserved - ${cost}::numeric)
          WHERE user_id = ${runRow.initiatedBy} AND date = ${runRow.creditDate}
        `);
        await tx.execute(sql`
          INSERT INTO credit_ledger (user_id, run_id, delta, reason)
          VALUES (${runRow.initiatedBy}, ${runId}, ${cost}, 'refund:cancelled')
        `);
      }
    }

    await recomputeRunStatus(tx, runId);
    return { cancelled: cancelled.length };
  });
}

export { CreditsExhaustedError, AcceptanceRequiredError };
