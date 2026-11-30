/**
 * Синхронизация каталога LLM для cron/ручного запуска.
 * --dry-run показывает изменения, --status читает настройки без вызова провайдера.
 */
import { defaultDotEnvPaths, loadRuntimeDotEnv, parseEnv } from "@seo/shared";
import {
  createDb,
  emitNotification,
  listAdminUsers,
  listLlmModels,
  listLlmSettings,
  mergeCatalogFacts,
  syncLlmCatalog,
  writeAuditLog,
} from "@seo/db";
import { LLM_TASKS, chooseTaskModel, createLlmProvider } from "@seo/llm";

loadRuntimeDotEnv(defaultDotEnvPaths());

const dryRun = process.argv.includes("--dry-run");
const statusOnly = process.argv.includes("--status");

async function printStatus(databaseUrl: string, defaultModel: string | undefined): Promise<void> {
  const handle = createDb(databaseUrl);
  try {
    const admins = await handle.withSystem(() => listAdminUsers(handle.db));
    const workspaceId = admins[0]?.workspaceId;
    if (!workspaceId) {
      process.stdout.write("status: администратор не найден, workspace неизвестен\n");
      return;
    }
    const models = await handle.withSystem(() => listLlmModels(handle.db));
    const settings = await handle.withWorkspace(workspaceId, () => listLlmSettings(handle.db, workspaceId));
    process.stdout.write(`status: workspace=${workspaceId} models=${models.length} default=${defaultModel ?? "(не задан)"}\n`);
    for (const model of models) {
      process.stdout.write(`  ${model.id} [${model.enabled ? "вкл" : "выкл"}${model.health === "missing" ? ", missing" : ""}]\n`);
    }
    const facts = new Map(models.map((model) => [model.id, {
      id: model.id, enabled: model.enabled, health: model.health,
    }] as const));
    for (const task of LLM_TASKS) {
      const setting = settings.find((row) => row.task === task);
      const choice = chooseTaskModel({
        preferred: setting?.modelId ?? null,
        fallback: setting?.fallback ?? [],
        defaultModel: defaultModel ?? "",
        facts,
      });
      const suffix = choice.model ? `${choice.model} (${choice.source})` : `НЕТ — ${choice.reason ?? "нет модели"}`;
      process.stdout.write(`  ${task}: ${suffix}\n`);
    }
  } finally {
    await handle.close();
  }
}

async function main(): Promise<void> {
  const env = parseEnv();
  const defaultModel = env.LLM_MODEL ?? env.OPENCODE_GO_MODEL;
  if (statusOnly) return printStatus(env.DATABASE_URL, defaultModel);
  if (!defaultModel) throw new Error("модель по умолчанию не задана");
  const handle = createDb(env.DATABASE_URL);
  try {
    const listed = await createLlmProvider(env).listModels();
    const knownRows = await handle.withSystem(() => listLlmModels(handle.db));
    const known = new Set(knownRows.map((row) => row.id));
    if (dryRun) {
      const current = new Set(listed.map((model) => model.id));
      const added = [...current].filter((id) => !known.has(id)).sort();
      const removed = [...known].filter((id) => !current.has(id)).sort();
      process.stdout.write(`dry-run: provider=${listed.length} known=${known.size} added=${added.length} removed=${removed.length}\n`);
      for (const id of added) process.stdout.write(`  + ${id}\n`);
      for (const id of removed) process.stdout.write(`  - ${id}\n`);
      process.stdout.write(`  default ${defaultModel}: ${current.has(defaultModel) ? "на месте" : "ИСЧЕЗЛА"}\n`);
      return;
    }
    const result = await handle.withSystem(() => syncLlmCatalog(handle.db, {
      models: mergeCatalogFacts(knownRows, listed),
      defaultModel,
    }));
    if (result.notification) {
      const notification = result.notification;
      const admins = await handle.withSystem(() => listAdminUsers(handle.db));
      for (const admin of admins) {
        await handle.withWorkspace(admin.workspaceId, () => emitNotification(handle.db, {
          userId: admin.id,
          kind: notification.kind,
          severity: notification.severity,
          titleRu: notification.titleRu,
          bodyRu: notification.bodyRu,
          entityType: notification.entityType,
          entityId: notification.entityId,
          actionRequired: notification.actionRequired,
        }));
      }
    }
    await handle.withSystem(() => writeAuditLog(handle.db, {
      userId: null,
      action: "llm.catalog.sync",
      target: "llm_models",
      meta: {
        source: "script",
        upserted: result.upserted,
        added: result.drift.added,
        removed: result.drift.removed,
        defaultMissing: result.drift.defaultMissing,
      },
    }));
    process.stdout.write(
      `synced: ${result.upserted} models, added=${result.drift.added.length}, removed=${result.drift.removed.length}, ` +
        `defaultMissing=${result.drift.defaultMissing}, notification=${result.notification ? "yes" : "no"}\n`,
    );
    for (const id of result.drift.added) process.stdout.write(`  + ${id}\n`);
    for (const id of result.drift.removed) process.stdout.write(`  - ${id}\n`);
  } finally {
    await handle.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`llm-catalog-sync failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
