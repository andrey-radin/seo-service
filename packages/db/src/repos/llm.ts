import { and, eq, sql } from "drizzle-orm";
import {
  detectCatalogDrift,
  driftNotification,
  type CatalogDrift,
  type DriftNotification,
  type LlmAvailableVia,
  type LlmBilling,
  type LlmModelFacts,
} from "@seo/llm";
import type { Database } from "../client";
import { llmModels, llmSettings } from "../schema/index";

/** Каталог моделей, доступность и настройки per-task. */

export interface LlmModelRow {
  id: string;
  displayName: string;
  apiFamily: string | null;
  contextWindow: number | null;
  capabilities: Record<string, unknown>;
  pricing: Record<string, unknown>;
  billing: LlmBilling;
  goMonthlyLimit: number | null;
  availableVia: LlmAvailableVia;
  enabled: boolean;
  health: string;
  syncedAt: Date | null;
}

// Legacy privacy columns remain in the schema for compatibility with existing
// installations, but are neither read nor updated by the application.
const modelColumns = {
  id: llmModels.id,
  displayName: llmModels.displayName,
  apiFamily: llmModels.apiFamily,
  contextWindow: llmModels.contextWindow,
  capabilities: llmModels.capabilities,
  pricing: llmModels.pricing,
  billing: llmModels.billing,
  goMonthlyLimit: llmModels.goMonthlyLimit,
  availableVia: llmModels.availableVia,
  enabled: llmModels.enabled,
  health: llmModels.health,
  syncedAt: llmModels.syncedAt,
};

type ModelRecord = Pick<typeof llmModels.$inferSelect, keyof typeof modelColumns>;

function toRow(row: ModelRecord): LlmModelRow {
  return {
    id: row.id,
    displayName: row.displayName,
    apiFamily: row.apiFamily,
    contextWindow: row.contextWindow,
    capabilities: row.capabilities,
    pricing: row.pricing,
    billing: row.billing as LlmBilling,
    goMonthlyLimit: row.goMonthlyLimit,
    availableVia: row.availableVia as LlmAvailableVia,
    enabled: row.enabled,
    health: row.health,
    syncedAt: row.syncedAt,
  };
}

export function factsOf(row: LlmModelRow): LlmModelFacts {
  return {
    id: row.id,
    enabled: row.enabled,
    health: row.health,
  };
}

export async function listLlmModels(
  db: Database,
  options: { enabledOnly?: boolean } = {},
): Promise<LlmModelRow[]> {
  const rows = options.enabledOnly
    ? await db.select(modelColumns).from(llmModels).where(eq(llmModels.enabled, true)).orderBy(llmModels.id)
    : await db.select(modelColumns).from(llmModels).orderBy(llmModels.id);
  return rows.map(toRow);
}

/** Доступность моделей для `chooseTaskModel`. */
export async function llmFactsMap(db: Database): Promise<Map<string, LlmModelFacts>> {
  const rows = await listLlmModels(db);
  return new Map(rows.map((row) => [row.id, factsOf(row)]));
}

export interface CatalogModelInput {
  id: string;
  displayName?: string;
  apiFamily?: string | null;
  contextWindow?: number | null;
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

/** Слияние списка провайдера с сохранёнными техническими данными каталога. */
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
 * FK — restrict): она помечается `health=missing` и не выбирается для вызовов.
 * Включённость (`enabled`) не трогаем: это выбор администратора, а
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

export async function getLlmModel(db: Database, modelId: string): Promise<LlmModelRow | null> {
  const rows = await db.select(modelColumns).from(llmModels).where(eq(llmModels.id, modelId)).limit(1);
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
    .returning(modelColumns);

  const row = updated[0];
  if (!row) throw new LlmSettingError(`не удалось обновить модель «${input.modelId}»`);
  return { before, after: toRow(row) };
}
