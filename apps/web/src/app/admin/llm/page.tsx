import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { LLM_TASKS, LLM_TASK_LABELS } from "@seo/llm";
import {
  decideForModel,
  getLlmPolicy,
  listLlmModels,
  listLlmSettings,
  policyConfigOf,
} from "@seo/db";
import AppShell from "@/components/app-shell";
import LlmAdminPanel from "@/components/llm-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §9.3: админский экран каталога LLM и политики per-task.
 *
 * Показывает факты провайдера (обучается ли на данных, срок хранения, регион,
 * оплата), решение политики по каждой модели и настройку модели для каждой
 * задачи. Ничего не «подкрашивает»: если модель не проходит политику, это
 * написано прямо и с причиной.
 */
export default async function LlmAdminPage() {
  const user = await requireAdmin();
  const db = getDb();
  const [models, policyRow, settings] = await Promise.all([
    listLlmModels(db),
    getLlmPolicy(db, user.workspaceId),
    listLlmSettings(db, user.workspaceId),
  ]);

  const policy = policyConfigOf(policyRow);
  const decisions = Object.fromEntries(
    models.map((model) => [model.id, decideForModel(model, policy)]),
  );

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">LLM: каталог и политика</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Каталог синхронизируется с провайдером, но факты приватности (обучение на
        данных, срок хранения, регион, оплата) провайдер не сообщает — их
        курирует администратор. Политика решает, какие модели допустимы для
        клиентских данных.
      </p>
      <LlmAdminPanel
        models={models.map((model) => ({
          id: model.id,
          displayName: model.displayName,
          enabled: model.enabled,
          health: model.health,
          trainsOnData: model.trainsOnData,
          retentionDays: model.retentionDays,
          regionRestrictions: model.regionRestrictions,
          billing: model.billing,
          availableVia: model.availableVia,
          syncedAt: model.syncedAt ? model.syncedAt.toISOString() : null,
          decision: decisions[model.id] ?? { allowed: false, requiresConfirmation: false, blockers: ["нет решения"], warnings: [] },
        }))}
        policy={{ mode: policyRow.mode, version: policyRow.version, perModelOverrides: policyRow.perModelOverrides }}
        settings={settings}
        tasks={LLM_TASKS.map((task) => ({ task, label: LLM_TASK_LABELS[task] }))}
      />
    </AppShell>
  );
}
