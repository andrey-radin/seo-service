/**
 * §9.1/§9.9: синхронизация каталога LLM без UI.
 *
 * Запуск (нужны DATABASE_URL и LLM_*):
 *   pnpm --filter @seo/worker exec tsx scripts/llm-catalog-sync.ts
 *   pnpm --filter @seo/worker exec tsx scripts/llm-catalog-sync.ts --dry-run
 *   pnpm --filter @seo/worker exec tsx scripts/llm-catalog-sync.ts --status
 *
 * Скрипт нужен для cron/ручной проверки: UI-кнопка синхронизирует каталог,
 * только когда админ открыл страницу, а дрейф модели нужно замечать и без
 * этого. Уведомление `model_drift` уходит администраторам workspace.
 *
 * `--dry-run` печатает, что изменилось бы, и ничего не пишет.
 * `--status` показывает решения политики и выбранную модель по задачам — это
 * ответ на вопрос «почему LLM-шаг недоступен». Провайдер при этом не нужен.
 */
import { defaultDotEnvPaths, loadDotEnv, parseEnv } from "@seo/shared";
import {
  createDb,
  decideForModel,
  emitNotification,
  getLlmPolicy,
  listAdminUsers,
  listLlmModels,
  listLlmSettings,
  mergeCatalogFacts,
  policyConfigOf,
  setLlmModelEnabled,
  syncLlmCatalog,
  writeAuditLog,
  type LlmModelRow,
} from "@seo/db";
import { LLM_TASKS, chooseTaskModel, createLlmProvider, type LlmModelFacts } from "@seo/llm";

loadDotEnv(defaultDotEnvPaths());

const dryRun = process.argv.includes("--dry-run");
const statusOnly = process.argv.includes("--status");

function factsOf(model: LlmModelRow): LlmModelFacts {
  return {
    id: model.id,
    trainsOnData: model.trainsOnData,
    retentionDays: model.retentionDays,
    regionRestrictions: model.regionRestrictions,
    billing: model.billing,
    availableVia: model.availableVia,
    enabled: model.enabled,
    health: model.health,
  };
}

/** `--status` только читает БД: ключ провайдера для этого не нужен. */
async function printStatus(databaseUrl: string, defaultModel: string | undefined): Promise<void> {
  const handle = createDb(databaseUrl);
  try {
    const admins = await listAdminUsers(handle.db);
    const workspaceId = admins[0]?.workspaceId;
    if (!workspaceId) {
      process.stdout.write("status: администратор не найден, workspace неизвестен\n");
      return;
    }

    const [models, policyRow, settings] = await Promise.all([
      listLlmModels(handle.db),
      getLlmPolicy(handle.db, workspaceId),
      listLlmSettings(handle.db, workspaceId),
    ]);
    const policy = policyConfigOf(policyRow);

    process.stdout.write(
      `status: workspace=${workspaceId} policy=${policy.mode} v${policyRow.version} ` +
        `models=${models.length} default=${defaultModel ?? "(не задан)"}\n`,
    );

    for (const model of models) {
      const decision = decideForModel(model, policy);
      const verdict = decision.allowed
        ? `можно${decision.requiresConfirmation ? " (с подтверждением)" : ""}`
        : `нельзя — ${decision.blockers.join("; ")}`;
      const state = `${model.enabled ? "вкл" : "выкл"}${model.health === "missing" ? ", missing" : ""}`;
      process.stdout.write(`  ${model.id} [${state}]: ${verdict}\n`);
      if (decision.warnings.length > 0) {
        process.stdout.write(`    предупреждения: ${decision.warnings.join("; ")}\n`);
      }
    }

    const facts = new Map(models.map((model) => [model.id, factsOf(model)] as const));
    for (const task of LLM_TASKS) {
      const setting = settings.find((row) => row.task === task) ?? null;
      const choice = chooseTaskModel({
        preferred: setting?.modelId ?? null,
        fallback: setting?.fallback ?? [],
        defaultModel: defaultModel ?? "",
        facts,
        policy,
      });
      const suffix = choice.model
        ? `${choice.model} (${choice.source})`
        : `НЕТ — ${choice.reason ?? "нет модели"}`;
      process.stdout.write(`  ${task}: ${suffix}\n`);
    }
  } finally {
    await handle.close();
  }
}

async function main(): Promise<void> {
  const env = parseEnv();

  if (statusOnly) {
    await printStatus(env.DATABASE_URL, env.LLM_MODEL);
    return;
  }

  const provider = createLlmProvider(env);
  const handle = createDb(env.DATABASE_URL);

  try {
    const defaultModel = env.LLM_MODEL;
    if (!defaultModel) {
      throw new Error("LLM_MODEL не задан: нечего считать моделью по умолчанию");
    }
    const listed = await provider.listModels();
    const knownRows = await listLlmModels(handle.db);
    const known = new Set(knownRows.map((row) => row.id));

    if (dryRun) {
      const current = new Set(listed.map((model) => model.id));
      const added = [...current].filter((id) => !known.has(id)).sort();
      const removed = [...known].filter((id) => !current.has(id)).sort();
      process.stdout.write(
        `dry-run: provider=${listed.length} known=${known.size} added=${added.length} removed=${removed.length}\n`,
      );
      for (const id of added) process.stdout.write(`  + ${id}\n`);
      for (const id of removed) process.stdout.write(`  - ${id}\n`);
      process.stdout.write(
        `  default ${defaultModel}: ${current.has(defaultModel) ? "на месте" : "ИСЧЕЗЛА"}\n`,
      );
      return;
    }

    const result = await syncLlmCatalog(handle.db, {
      models: mergeCatalogFacts(knownRows, listed),
      defaultModel,
    });

    for (const model of listed) {
      if (!known.has(model.id)) {
        await setLlmModelEnabled(handle.db, { modelId: model.id, enabled: false });
      }
    }

    if (result.notification) {
      const admins = await listAdminUsers(handle.db);
      for (const admin of admins) {
        await emitNotification(handle.db, {
          userId: admin.id,
          kind: result.notification.kind,
          severity: result.notification.severity,
          titleRu: result.notification.titleRu,
          bodyRu: result.notification.bodyRu,
          entityType: result.notification.entityType,
          entityId: result.notification.entityId,
          actionRequired: result.notification.actionRequired,
        });
      }
    }

    await writeAuditLog(handle.db, {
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
    });

    process.stdout.write(
      `synced: ${result.upserted} models, added=${result.drift.added.length}, ` +
        `removed=${result.drift.removed.length}, ` +
        `defaultMissing=${result.drift.defaultMissing}, ` +
        `notification=${result.notification ? "yes" : "no"}\n`,
    );
    for (const id of result.drift.added) process.stdout.write(`  + ${id}\n`);
    for (const id of result.drift.removed) process.stdout.write(`  - ${id}\n`);
  } finally {
    await handle.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `llm-catalog-sync failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
