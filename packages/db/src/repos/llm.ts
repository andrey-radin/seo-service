import { and, eq, sql } from "drizzle-orm";
import {
  detectCatalogDrift,
  driftNotification,
  evaluateModelPolicy,
  type CatalogDrift,
  type DriftNotification,
  type LlmAvailableVia,
  type LlmBilling,
  type LlmModelFacts,
  type LlmPolicyConfig,
  type LlmPolicyMode,
} from "@seo/llm";
import type { Database } from "../client";
import { llmModels, llmPolicy, llmSettings } from "../schema/index";

/**
 * §9.1–§9.9: каталог моделей, политика и настройки per-task.
 *
 * Репозиторий намеренно тонкий: решения (что запрещено, что выбрать) считает
 * `@seo/llm` чистыми функциями, здесь — только хранение и сверка с БД. Так
 * политику можно показать в UI, записать в audit_log и проверить тестом без
 * базы, а код запросов остаётся очевидным.
 */

export interface LlmModelRow {
  id: string;
  displayName: string;
  apiFamily: string | null;
  contextWindow: number | null;
  capabilities: Record<string, unknown>;
  pricing: Record<string, unknown>;
  billing: LlmBilling;
  goMonthlyLimit: number | null;
  retentionDays: number | null;
  trainsOnData: boolean;
  regionRestrictions: string[];
  availableVia: LlmAvailableVia;
  enabled: boolean;
  health: string;
  syncedAt: Date | null;
}

function toRow(row: typeof llmModels.$inferSelect): LlmModelRow {
  return {
    id: row.id,
    displayName: row.displayName,
    apiFamily: row.apiFamily,
    contextWindow: row.contextWindow,
    capabilities: row.capabilities,
    pricing: row.pricing,
    billing: row.billing as LlmBilling,
    goMonthlyLimit: row.goMonthlyLimit,
    retentionDays: row.retentionDays,
    trainsOnData: row.trainsOnData,
    regionRestrictions: row.regionRestrictions,
    availableVia: row.availableVia as LlmAvailableVia,
    enabled: row.enabled,
    health: row.health,
    syncedAt: row.syncedAt,
  };
}

export function factsOf(row: LlmModelRow): LlmModelFacts {
  return {
    id: row.id,
    trainsOnData: row.trainsOnData,
    retentionDays: row.retentionDays,
    regionRestrictions: row.regionRestrictions,
    billing: row.billing,
    availableVia: row.availableVia,
    enabled: row.enabled,
    health: row.health,
  };
}

export async function listLlmModels(
  db: Database,
  options: { enabledOnly?: boolean } = {},
): Promise<LlmModelRow[]> {
  const rows = options.enabledOnly
    ? await db.select().from(llmModels).where(eq(llmModels.enabled, true)).orderBy(llmModels.id)
    : await db.select().from(llmModels).orderBy(llmModels.id);
  return rows.map(toRow);
}

/** Факты по каталогу — вход для `chooseTaskModel`/`evaluateModelPolicy`. */
export async function llmFactsMap(db: Database): Promise<Map<string, LlmModelFacts>> {
  const rows = await listLlmModels(db);
  return new Map(rows.map((row) => [row.id, factsOf(row)]));
}

export interface CatalogModelInput {
  id: string;
  displayName?: string;
  apiFamily?: string | null;
  contextWindow?: number | null;
  /** Курируемые факты: провайдер их не сообщает (§9.1). */
  trainsOnData?: boolean;
  retentionDays?: number | null;
  regionRestrictions?: string[];
  billing?: LlmBilling;
  availableVia?: LlmAvailableVia;
  capabilities?: Record<string, unknown>;
  pricing?: Record<string, unknown>;
}

export interface SyncCatalogInput {
  models: readonly CatalogModelInput[];
  /** Модель по умолчанию из env/настроек. */
  defaultModel: string;
  fallback?: readonly string[];
  now?: Date;
}

/**
 * Слияние каталога провайдера с курируемыми фактами (§9.1).
 *
 * Провайдер отдаёт только идентификаторы: обучается ли модель на данных,
 * сколько хранит и как оплачивается — он не сообщает. Поэтому уже известные
 * факты сохраняются, а новая модель получает **консервативный** дефолт:
 * «обучается на данных», срок хранения неизвестен, оплата с баланса. Такую
 * модель политика не пропустит, пока админ не подтвердит факты — и это
 * правильный порядок: сначала факты, потом данные клиента.
 */
export function mergeCatalogFacts(
  existing: readonly LlmModelRow[],
  listed: readonly { id: string; displayName?: string }[],
): CatalogModelInput[] {
  const known = new Map(existing.map((row) => [row.id, row]));
  return listed.map((model) => {
    const row = known.get(model.id);
    return {
      id: model.id,
      displayName: row?.displayName ?? model.displayName ?? model.id,
      apiFamily: row?.apiFamily ?? null,
      contextWindow: row?.contextWindow ?? null,
      trainsOnData: row ? row.trainsOnData : true,
      retentionDays: row ? row.retentionDays : null,
      regionRestrictions: row?.regionRestrictions ?? [],
      billing: row?.billing ?? "balance",
      availableVia: row?.availableVia ?? "api",
      capabilities: row?.capabilities ?? {},
      pricing: row?.pricing ?? {},
    };
  });
}

export interface SyncCatalogResult {
  drift: CatalogDrift;
  notification: DriftNotification | null;
  /** Сколько записей добавлено/обновлено. */
  upserted: number;
  /** Помечены `health=missing`: были в каталоге, у провайдера исчезли. */
  markedMissing: string[];
}

/**
 * Синхронизация каталога с провайдером (§9.1, §9.9).
 *
 * Исчезнувшая модель **не удаляется** (на неё могут ссылаться `llm_settings`,
 * FK — restrict): она помечается `health=missing`, и политика её больше не
 * пропускает. Включённость (`enabled`) не трогаем: это выбор администратора, а
 * не следствие синхронизации.
 */
export async function syncLlmCatalog(
  db: Database,
  input: SyncCatalogInput,
): Promise<SyncCatalogResult> {
  const now = input.now ?? new Date();
  const previous = (await listLlmModels(db)).map((row) => row.id);
  const current = input.models.map((model) => model.id);

  const drift = detectCatalogDrift(previous, current, {
    defaultModel: input.defaultModel,
    fallback: input.fallback ?? [],
  });

  for (const model of input.models) {
    const values = {
      id: model.id,
      displayName: model.displayName ?? model.id,
      apiFamily: model.apiFamily ?? null,
      contextWindow: model.contextWindow ?? null,
      trainsOnData: model.trainsOnData ?? false,
      retentionDays: model.retentionDays ?? null,
      regionRestrictions: model.regionRestrictions ?? [],
      billing: model.billing ?? "go_included",
      availableVia: model.availableVia ?? "both",
      capabilities: model.capabilities ?? {},
      pricing: model.pricing ?? {},
      health: "ok",
      syncedAt: now,
    };
    await db
      .insert(llmModels)
      .values(values)
      .onConflictDoUpdate({
        target: llmModels.id,
        set: {
          displayName: values.displayName,
          apiFamily: values.apiFamily,
          contextWindow: values.contextWindow,
          trainsOnData: values.trainsOnData,
          retentionDays: values.retentionDays,
          regionRestrictions: values.regionRestrictions,
          billing: values.billing,
          availableVia: values.availableVia,
          capabilities: values.capabilities,
          pricing: values.pricing,
          health: "ok",
          syncedAt: now,
        },
      });
  }

  if (drift.removed.length > 0) {
    await db
      .update(llmModels)
      .set({ health: "missing", syncedAt: now })
      .where(sql`${llmModels.id} IN ${drift.removed}`);
  }

  return {
    drift,
    notification: driftNotification(drift, {
      defaultModel: input.defaultModel,
      fallback: input.fallback ?? [],
    }),
    upserted: input.models.length,
    markedMissing: drift.removed,
  };
}

export interface LlmSettingRow {
  task: string;
  modelId: string;
  fallback: string[];
}

export async function listLlmSettings(db: Database, workspaceId: string): Promise<LlmSettingRow[]> {
  const rows = await db
    .select({
      task: llmSettings.task,
      modelId: llmSettings.modelId,
      fallback: llmSettings.fallback,
    })
    .from(llmSettings)
    .where(eq(llmSettings.workspaceId, workspaceId))
    .orderBy(llmSettings.task);
  return rows.map((row) => ({ task: row.task, modelId: row.modelId, fallback: row.fallback }));
}

export class LlmSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmSettingError";
  }
}

/**
 * Запись настройки задачи. Проверяем, что модель есть в каталоге и что она не
 * помечена исчезнувшей: сохранить «настройку в пустоту» — значит узнать о
 * проблеме при первом запуске, а не сейчас.
 */
export async function setLlmSetting(
  db: Database,
  input: { workspaceId: string; task: string; modelId: string; fallback?: string[] },
): Promise<LlmSettingRow> {
  const model = await db
    .select({ id: llmModels.id, health: llmModels.health })
    .from(llmModels)
    .where(eq(llmModels.id, input.modelId))
    .limit(1);
  if (!model[0]) {
    throw new LlmSettingError(`модели «${input.modelId}» нет в каталоге`);
  }
  if (model[0].health === "missing") {
    throw new LlmSettingError(`модель «${input.modelId}» исчезла из каталога провайдера`);
  }

  const fallback = [...new Set(input.fallback ?? [])].filter((id) => id !== input.modelId);
  await db
    .insert(llmSettings)
    .values({
      workspaceId: input.workspaceId,
      task: input.task,
      modelId: input.modelId,
      fallback,
    })
    .onConflictDoUpdate({
      target: [llmSettings.workspaceId, llmSettings.task],
      set: { modelId: input.modelId, fallback },
    });

  return { task: input.task, modelId: input.modelId, fallback };
}

export async function deleteLlmSetting(
  db: Database,
  input: { workspaceId: string; task: string },
): Promise<boolean> {
  const deleted = await db
    .delete(llmSettings)
    .where(and(eq(llmSettings.workspaceId, input.workspaceId), eq(llmSettings.task, input.task)))
    .returning({ task: llmSettings.task });
  return deleted.length > 0;
}

export interface LlmPolicyRow {
  mode: LlmPolicyMode;
  perModelOverrides: Record<string, Record<string, unknown>>;
  version: number;
}

export async function getLlmPolicy(db: Database, workspaceId: string): Promise<LlmPolicyRow> {
  const rows = await db
    .select({
      mode: llmPolicy.mode,
      perModelOverrides: llmPolicy.perModelOverrides,
      version: llmPolicy.version,
    })
    .from(llmPolicy)
    .where(eq(llmPolicy.workspaceId, workspaceId))
    .limit(1);

  const row = rows[0];
  if (!row) return { mode: "strict", perModelOverrides: {}, version: 0 };
  return {
    mode: row.mode as LlmPolicyMode,
    perModelOverrides: row.perModelOverrides as Record<string, Record<string, unknown>>,
    version: row.version,
  };
}

/** Политика в виде, который понимает `@seo/llm`. */
export function policyConfigOf(row: LlmPolicyRow): LlmPolicyConfig {
  return {
    mode: row.mode,
    perModelOverrides: row.perModelOverrides,
  };
}

/**
 * Сохранение политики: `version` растёт при каждом изменении — он попадает в
 * манифест прогона, поэтому по отчёту видно, по какой политике считали.
 */
export async function setLlmPolicy(
  db: Database,
  input: { workspaceId: string; mode: LlmPolicyMode; perModelOverrides?: Record<string, unknown> },
): Promise<LlmPolicyRow> {
  const inserted = await db
    .insert(llmPolicy)
    .values({
      workspaceId: input.workspaceId,
      mode: input.mode,
      perModelOverrides: (input.perModelOverrides ?? {}) as Record<string, unknown>,
      version: 1,
    })
    .onConflictDoUpdate({
      target: llmPolicy.workspaceId,
      set: {
        mode: input.mode,
        perModelOverrides: (input.perModelOverrides ?? {}) as Record<string, unknown>,
        version: sql`${llmPolicy.version} + 1`,
      },
    })
    .returning({
      mode: llmPolicy.mode,
      perModelOverrides: llmPolicy.perModelOverrides,
      version: llmPolicy.version,
    });

  const row = inserted[0];
  if (!row) throw new LlmSettingError("не удалось сохранить политику LLM");
  return {
    mode: row.mode as LlmPolicyMode,
    perModelOverrides: row.perModelOverrides as Record<string, Record<string, unknown>>,
    version: row.version,
  };
}

/** Решение политики по конкретной модели — то, что показывает UI. */
export function decideForModel(row: LlmModelRow, policy: LlmPolicyConfig) {
  return evaluateModelPolicy(factsOf(row), policy);
}

export async function getLlmModel(db: Database, modelId: string): Promise<LlmModelRow | null> {
  const rows = await db.select().from(llmModels).where(eq(llmModels.id, modelId)).limit(1);
  const row = rows[0];
  return row ? toRow(row) : null;
}

/**
 * Включение/выключение модели администратором. Возвращает строку до изменения —
 * по ней видно, что именно человек включил (для audit_log и предупреждения).
 */
export async function setLlmModelEnabled(
  db: Database,
  input: { modelId: string; enabled: boolean },
): Promise<{ before: LlmModelRow; after: LlmModelRow }> {
  const before = await getLlmModel(db, input.modelId);
  if (!before) throw new LlmSettingError(`модели «${input.modelId}» нет в каталоге`);

  const updated = await db
    .update(llmModels)
    .set({ enabled: input.enabled })
    .where(eq(llmModels.id, input.modelId))
    .returning();

  const row = updated[0];
  if (!row) throw new LlmSettingError(`не удалось обновить модель «${input.modelId}»`);
  return { before, after: toRow(row) };
}

/** Курируемые факты модели (privacy/region/billing) — правит администратор, не sync. */
export async function setLlmModelFacts(
  db: Database,
  input: {
    modelId: string;
    trainsOnData?: boolean;
    retentionDays?: number | null;
    regionRestrictions?: string[];
    billing?: LlmBilling;
    availableVia?: LlmAvailableVia;
  },
): Promise<LlmModelRow> {
  const updated = await db
    .update(llmModels)
    .set({
      ...(input.trainsOnData !== undefined ? { trainsOnData: input.trainsOnData } : {}),
      ...(input.retentionDays !== undefined ? { retentionDays: input.retentionDays } : {}),
      ...(input.regionRestrictions !== undefined
        ? { regionRestrictions: input.regionRestrictions }
        : {}),
      ...(input.billing !== undefined ? { billing: input.billing } : {}),
      ...(input.availableVia !== undefined ? { availableVia: input.availableVia } : {}),
    })
    .where(eq(llmModels.id, input.modelId))
    .returning();

  const row = updated[0];
  if (!row) throw new LlmSettingError(`модели «${input.modelId}» нет в каталоге`);
  return toRow(row);
}
