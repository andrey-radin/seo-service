"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export interface LlmModelView {
  id: string;
  displayName: string;
  enabled: boolean;
  health: string;
  syncedAt: string | null;
}

export interface LlmSettingView {
  task: string;
  modelId: string;
  fallback: string[];
}

export interface LlmTaskOption {
  task: string;
  label: string;
}

export default function LlmAdminPanel({ models, settings, tasks }: {
  models: LlmModelView[];
  settings: LlmSettingView[];
  tasks: LlmTaskOption[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [taskModel, setTaskModel] = useState<Record<string, string>>(() =>
    Object.fromEntries(settings.map((setting) => [setting.task, setting.modelId])),
  );
  const settingsByTask = new Map(settings.map((setting) => [setting.task, setting]));
  const enabledModels = models.filter((model) => model.enabled && model.health !== "missing");
  const [smartModel, setSmartModel] = useState(taskModel.content_generate ?? enabledModels[0]?.id ?? "");
  const [simpleModel, setSimpleModel] = useState(taskModel.meta_tag_edit ?? enabledModels[1]?.id ?? enabledModels[0]?.id ?? "");

  async function call(action: string, payload: Record<string, unknown>): Promise<unknown | null> {
    setPending(action);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Действие не выполнено");
        return null;
      }
      router.refresh();
      return data;
    } catch {
      setError("Ошибка сети");
      return null;
    } finally {
      setPending(null);
    }
  }

  async function sync(): Promise<void> {
    const result = (await call("sync", { action: "sync" })) as
      | { upserted: number; drift: { added: string[]; removed: string[]; defaultMissing: boolean } }
      | null;
    if (!result) return;
    const parts = [`каталог: ${result.upserted} моделей`];
    if (result.drift.added.length) parts.push(`новые: ${result.drift.added.join(", ")}`);
    if (result.drift.removed.length) parts.push(`исчезли: ${result.drift.removed.join(", ")}`);
    if (result.drift.defaultMissing) parts.push("модель по умолчанию исчезла — нужен выбор");
    setNotice(parts.join("; "));
  }

  async function saveSetting(task: string, modelId: string): Promise<void> {
    const result = modelId
      ? await call(`setting:${task}`, { action: "setting", task, modelId })
      : await call(`setting:${task}`, { action: "setting.delete", task });
    if (result) setTaskModel((current) => ({ ...current, [task]: modelId }));
  }

  return (
    <div className="mt-6 space-y-6">
      {error && <p className="rounded bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
      {notice && <p className="rounded bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{notice}</p>}
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-medium text-muted-foreground">Каталог моделей</h2>
          <button type="button" onClick={() => void sync()} disabled={pending !== null}
            className="rounded-lg border border-border px-3 py-1 text-sm text-foreground/80 disabled:opacity-50">
            {pending === "sync" ? "Синхронизация…" : "Синхронизировать с провайдером"}
          </button>
        </div>
        {models.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Каталог пуст. Синхронизируйте его с провайдером.</p>
        ) : (
          <ul className="mt-4 divide-y divide-border">
            {models.map((model) => (
              <li key={model.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <span className="font-mono text-sm text-foreground">{model.id}</span>
                  {model.health === "missing" && <span className="ml-2 text-xs text-red-400">исчезла у провайдера</span>}
                  <div className="mt-1 text-xs text-muted-foreground">
                    {model.enabled ? "включена" : "выключена"} · синхронизирована{" "}
                    {model.syncedAt ? new Date(model.syncedAt).toLocaleString("ru-RU") : "—"}
                  </div>
                </div>
                <button type="button"
                  onClick={() => void call(`toggle:${model.id}`, { action: "toggle", modelId: model.id, enabled: !model.enabled })}
                  disabled={pending !== null || model.health === "missing"}
                  className="rounded-lg border border-border px-3 py-1 text-sm text-foreground/80 disabled:opacity-40">
                  {model.enabled ? "Выключить" : "Включить"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4">
        <h2 className="text-base font-medium text-emerald-300">Быстрый пресет: умная + простая</h2>
        <p className="mt-2 text-sm text-emerald-300">
          Умная модель: контент, интерпретация аудита, чат и качество цитирования. Простая: метатеги и темы. После применения можно переопределить любую задачу вручную.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm text-emerald-300">Умная модель
            <select value={smartModel} onChange={(event) => setSmartModel(event.target.value)} className="mt-1 block min-w-64 rounded-md border border-emerald-500/30 px-3 py-1 text-sm">
              {enabledModels.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
            </select>
          </label>
          <label className="text-sm text-emerald-300">Простая модель
            <select value={simpleModel} onChange={(event) => setSimpleModel(event.target.value)} className="mt-1 block min-w-64 rounded-md border border-emerald-500/30 px-3 py-1 text-sm">
              {enabledModels.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
            </select>
          </label>
          <button type="button" disabled={pending !== null || !smartModel || !simpleModel}
            onClick={() => void call("preset", { action: "preset", complexModel: smartModel, simpleModel: simpleModel })}
            className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white hover:bg-emerald-600 disabled:opacity-50">
            {pending === "preset" ? "Применяю…" : "Применить к задачам"}
          </button>
        </div>
      </section>
      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Модель для задачи</h2>
        <p className="mt-2 text-xs text-muted-foreground">
          Если модель выключена или исчезла, используется доступная замена либо модель из окружения.
        </p>
        <ul className="mt-4 space-y-3">
          {tasks.map((option) => {
            const setting = settingsByTask.get(option.task);
            return (
              <li key={option.task} className="flex flex-wrap items-center gap-3">
                <span className="w-56 text-sm text-foreground/80">{option.label}</span>
                <select value={taskModel[option.task] ?? ""}
                  onChange={(event) => void saveSetting(option.task, event.target.value)}
                  disabled={pending !== null}
                  className="min-w-64 rounded-lg border border-border px-3 py-1 text-sm">
                  <option value="">— из окружения —</option>
                  {models.filter((model) => model.health !== "missing").map((model) => (
                    <option key={model.id} value={model.id}>{model.id}{model.enabled ? "" : " (выключена)"}</option>
                  ))}
                </select>
                {setting && setting.fallback.length > 0 && <span className="text-xs text-muted-foreground">замены: {setting.fallback.join(", ")}</span>}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
