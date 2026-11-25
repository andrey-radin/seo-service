"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * §9.3: каталог LLM и политика — интерактивная часть.
 *
 * Клиент ничего не решает сам: решения политики приходят с сервера, а действия
 * (`sync`, `toggle`, `setting`, `policy`) уходят в API и попадают в audit_log.
 * Включение модели, обучающейся на данных, требует отдельного подтверждения —
 * это не «ещё один чекбокс», а осознанное действие (§9.4).
 */

export interface LlmModelView {
  id: string;
  displayName: string;
  enabled: boolean;
  health: string;
  trainsOnData: boolean;
  retentionDays: number | null;
  regionRestrictions: string[];
  billing: string;
  availableVia: string;
  syncedAt: string | null;
  decision: {
    allowed: boolean;
    requiresConfirmation: boolean;
    blockers: string[];
    warnings: string[];
  };
}

export interface LlmPolicyView {
  mode: "strict" | "relaxed" | "custom";
  version: number;
  perModelOverrides: Record<string, Record<string, unknown>>;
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

const BILLING_LABELS: Record<string, string> = {
  go_included: "входит в Go",
  balance: "с баланса",
  free_opencode_only: "free (только opencode)",
};

const POLICY_LABELS: Record<string, string> = {
  strict: "strict — блокирует обучение на данных, хранение и оплату с баланса",
  relaxed: "relaxed — хранение и баланс с предупреждением, обучение по opt-in",
  custom: "custom — без запретов, риск показывается",
};

export default function LlmAdminPanel({
  models,
  policy,
  settings,
  tasks,
}: {
  models: LlmModelView[];
  policy: LlmPolicyView;
  settings: LlmSettingView[];
  tasks: LlmTaskOption[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState(policy.mode);
  const [taskModel, setTaskModel] = useState<Record<string, string>>(() =>
    Object.fromEntries(settings.map((setting) => [setting.task, setting.modelId])),
  );

  const settingsByTask = new Map(settings.map((setting) => [setting.task, setting]));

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
      const data = (await response.json()) as { error?: string; detail?: string };
      if (!response.ok) {
        setError(data.detail ? `${data.error}: ${data.detail}` : (data.error ?? "Действие не выполнено"));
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
    if (result.drift.added.length > 0) parts.push(`новые: ${result.drift.added.join(", ")}`);
    if (result.drift.removed.length > 0) parts.push(`исчезли: ${result.drift.removed.join(", ")}`);
    if (result.drift.defaultMissing) parts.push("модель по умолчанию исчезла — нужен выбор");
    setNotice(parts.join("; "));
  }

  async function toggle(model: LlmModelView): Promise<void> {
    if (!model.enabled && model.trainsOnData) {
      const confirmed = window.confirm(
        `Модель «${model.id}» обучается на переданных данных. Включение будет записано в журнал. Продолжить?`,
      );
      if (!confirmed) return;
    }
    await call(`toggle:${model.id}`, {
      action: "toggle",
      modelId: model.id,
      enabled: !model.enabled,
      confirmTraining: true,
    });
  }

  async function saveFacts(
    model: LlmModelView,
    facts: { trainsOnData: boolean; retentionDays: number | null },
  ): Promise<void> {
    await call(`facts:${model.id}`, { action: "facts", modelId: model.id, facts });
  }

  async function savePolicy(): Promise<void> {
    await call("policy", { action: "policy", mode });
    setNotice("политика сохранена, версия увеличена");
  }

  async function saveSetting(task: string, modelId: string): Promise<void> {
    if (!modelId) {
      await call(`setting:${task}`, { action: "setting.delete", task });
      return;
    }
    await call(`setting:${task}`, { action: "setting", task, modelId });
  }

  return (
    <div className="mt-6 space-y-6">
      {error && (
        <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}
      {notice && (
        <p className="rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>
      )}

      <section className="rounded-lg border border-zinc-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-medium text-zinc-500">Политика данных</h2>
          <span className="text-xs text-zinc-400">версия {policy.version}</span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as LlmPolicyView["mode"])}
            className="rounded-md border border-zinc-300 px-3 py-1 text-sm"
          >
            {Object.entries(POLICY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void savePolicy()}
            disabled={pending !== null}
            className="rounded-md bg-zinc-900 px-3 py-1 text-sm text-white disabled:opacity-50"
          >
            Сохранить
          </button>
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          PII-фильтр действует при любом режиме и от этой настройки не зависит.
        </p>
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-medium text-zinc-500">Каталог моделей</h2>
          <button
            type="button"
            onClick={() => void sync()}
            disabled={pending !== null}
            className="rounded-md border border-zinc-300 px-3 py-1 text-sm text-zinc-700 disabled:opacity-50"
          >
            {pending === "sync" ? "Синхронизация…" : "Синхронизировать с провайдером"}
          </button>
        </div>

        {models.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            Каталог пуст: нажмите «Синхронизировать». Новые модели приходят
            выключенными — факты приватности нужно подтвердить вручную.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-zinc-100">
            {models.map((model) => (
              <li key={model.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm text-zinc-900">{model.id}</span>
                      {model.health === "missing" && (
                        <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-700">
                          исчезла у провайдера
                        </span>
                      )}
                      {model.trainsOnData && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                          обучается на данных
                        </span>
                      )}
                      {model.retentionDays !== null && model.retentionDays > 0 && (
                        <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                          хранение {model.retentionDays} дн.
                        </span>
                      )}
                      {model.regionRestrictions.includes("RU") && (
                        <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                          недоступна в РФ
                        </span>
                      )}
                      <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                        {BILLING_LABELS[model.billing] ?? model.billing}
                      </span>
                    </div>

                    <div className="mt-1 text-xs">
                      {model.decision.allowed ? (
                        <span className="text-emerald-700">
                          политика: допускается
                          {model.decision.requiresConfirmation ? " (с подтверждением)" : ""}
                        </span>
                      ) : (
                        <span className="text-red-700">
                          политика: запрещено — {model.decision.blockers.join("; ")}
                        </span>
                      )}
                    </div>
                    {model.decision.warnings.length > 0 && (
                      <div className="mt-1 text-xs text-amber-700">
                        {model.decision.warnings.join("; ")}
                      </div>
                    )}
                    <div className="mt-1 text-xs text-zinc-400">
                      {model.enabled ? "включена" : "выключена"} · синхронизирована{" "}
                      {model.syncedAt ? new Date(model.syncedAt).toLocaleString("ru-RU") : "—"}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <button
                      type="button"
                      onClick={() => void toggle(model)}
                      disabled={pending !== null || model.health === "missing"}
                      className="rounded-md border border-zinc-300 px-3 py-1 text-sm text-zinc-700 disabled:opacity-40"
                    >
                      {model.enabled ? "Выключить" : "Включить"}
                    </button>
                    <FactsEditor model={model} disabled={pending !== null} onSave={saveFacts} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Модель по умолчанию для задачи</h2>
        <p className="mt-2 text-xs text-zinc-500">
          Если настроенная модель не проходит политику, берётся первая доступная из
          цепочки замен, иначе — модель из окружения. Если не проходит ни одна,
          LLM-шаг честно недоступен.
        </p>
        <ul className="mt-4 space-y-3">
          {tasks.map((option) => {
            const setting = settingsByTask.get(option.task);
            const value = taskModel[option.task] ?? "";
            return (
              <li key={option.task} className="flex flex-wrap items-center gap-3">
                <span className="w-56 text-sm text-zinc-700">{option.label}</span>
                <select
                  value={value}
                  onChange={(event) => {
                    const next = event.target.value;
                    setTaskModel((current) => ({ ...current, [option.task]: next }));
                    void saveSetting(option.task, next);
                  }}
                  disabled={pending !== null}
                  className="min-w-64 rounded-md border border-zinc-300 px-3 py-1 text-sm"
                >
                  <option value="">— из окружения —</option>
                  {models
                    .filter((model) => model.health !== "missing")
                    .map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.id}
                        {model.enabled ? "" : " (выключена)"}
                      </option>
                    ))}
                </select>
                {setting && setting.fallback.length > 0 && (
                  <span className="text-xs text-zinc-500">
                    замены: {setting.fallback.join(", ")}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** Правка курируемых фактов: провайдер их не сообщает, ошибиться тут легко. */
function FactsEditor({
  model,
  disabled,
  onSave,
}: {
  model: LlmModelView;
  disabled: boolean;
  onSave: (
    model: LlmModelView,
    facts: { trainsOnData: boolean; retentionDays: number | null },
  ) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [trainsOnData, setTrainsOnData] = useState(model.trainsOnData);
  const [retention, setRetention] = useState(
    model.retentionDays === null ? "" : String(model.retentionDays),
  );

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-zinc-500 underline hover:text-zinc-800"
      >
        Факты приватности
      </button>
    );
  }

  return (
    <div className="w-72 space-y-2 rounded-md border border-zinc-200 p-2 text-xs">
      <label className="flex items-center gap-2 text-zinc-700">
        <input
          type="checkbox"
          checked={trainsOnData}
          onChange={(event) => setTrainsOnData(event.target.checked)}
        />
        обучается на данных
      </label>
      <label className="flex items-center gap-2 text-zinc-700">
        хранение, дней
        <input
          type="number"
          min={0}
          value={retention}
          onChange={(event) => setRetention(event.target.value)}
          placeholder="неизвестно"
          className="w-24 rounded border border-zinc-300 px-2 py-0.5"
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const trimmed = retention.trim();
            void onSave(model, {
              trainsOnData,
              retentionDays: trimmed === "" ? null : Number(trimmed),
            });
            setOpen(false);
          }}
          className="rounded bg-zinc-900 px-2 py-0.5 text-white disabled:opacity-50"
        >
          Сохранить
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded border border-zinc-300 px-2 py-0.5 text-zinc-700"
        >
          Отмена
        </button>
      </div>
    </div>
  );
}
