import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { LLM_TASKS, LLM_TASK_LABELS } from "@seo/llm";
import { listLlmModels, listLlmSettings } from "@seo/db";
import LlmAdminPanel from "@/components/llm-admin-panel";

export const dynamic = "force-dynamic";

export default async function LlmAdminPage() {
  const user = await requireAdmin();
  const [models, settings] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const models = await listLlmModels(db);
    const settings = await listLlmSettings(db, user.workspaceId);
    return [models, settings] as const;
  });

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">LLM: каталог моделей</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Синхронизируйте каталог с провайдером и выберите модели для задач.
        Лимиты стоимости настраиваются отдельно.
      </p>
      <LlmAdminPanel
        models={models.map((model) => ({
          id: model.id,
          displayName: model.displayName,
          enabled: model.enabled,
          health: model.health,
          syncedAt: model.syncedAt ? model.syncedAt.toISOString() : null,
        }))}
        settings={settings}
        tasks={LLM_TASKS.map((task) => ({ task, label: LLM_TASK_LABELS[task] }))}
      />
    </>
  );
}
