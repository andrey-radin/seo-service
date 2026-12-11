"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ui/feedback";
import { formatMskDateTime } from "@/lib/datetime";

/** §26 (F6): список ключей API + создание (секрет показывается один раз). */
export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  disabled: boolean;
  rateLimit: number;
  lastUsedAt: string | null;
  createdAt: string;
  ownerEmail: string | null;
}

function formatDate(value: string | null): string {
  if (!value) return "не использовался";
  return formatMskDateTime(value);
}

export default function ApiKeysPanel({
  keys,
  showOwner,
}: {
  keys: ApiKeyView[];
  showOwner: boolean;
}) {
  const router = useRouter();
  const feedback = useFeedback();
  const [name, setName] = useState("");
  const [rateLimit, setRateLimit] = useState(60);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const active = keys.filter((key) => !key.disabled);
  const revoked = keys.filter((key) => key.disabled);

  async function createKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setCopied(false);
    try {
      const response = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, rateLimit }),
      });
      const data = (await response.json()) as {
        error?: string;
        token?: string;
      };
      if (!response.ok || !data.token) {
        setError(data.error ?? "Не удалось создать ключ");
        return;
      }
      setSecret(data.token);
      setName("");
      feedback.toast("Ключ создан", "success");
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(false);
    }
  }

  async function revokeKey(id: string) {
    const confirmed = await feedback.confirm({
      title: "Отозвать ключ?",
      description: "Интеграции с ним перестанут работать. Отменить это действие нельзя.",
      confirmLabel: "Отозвать",
      tone: "danger",
    });
    if (!confirmed) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/api-keys", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось отозвать ключ");
        return;
      }
      feedback.toast("Ключ отозван", "success");
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(false);
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      feedback.toast("Ключ скопирован", "success");
    } catch {
      setError("Браузер не дал скопировать — выделите ключ вручную.");
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-border bg-card p-4">
      <h2 className="text-base font-medium text-muted-foreground">API-ключи (REST v1)</h2>
      <p className="mt-2 text-xs text-muted-foreground">
        Нужны только для внутренних скриптов, BI и интеграций. Для ручной SEO-работы
        ключ не требуется. Он даёт read-only доступ к проектам, прогонам и находкам
        своего пользователя. Секрет показывается один раз; в базе хранится только
        sha256. Блокировка пользователя отключает его ключи.
      </p>

      {error && <p className="mt-2 text-sm text-danger">{error}</p>}

      {secret && (
        <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3">
          <p className="text-xs font-medium text-warning">
            Сохраните ключ сейчас — больше он не покажется:
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-card px-2 py-1 text-xs text-foreground/90">
              {secret}
            </code>
            <button
              type="button"
              onClick={copySecret}
              className="shrink-0 rounded-md border border-warning/40 px-2 py-1 text-xs text-warning hover:bg-warning/10"
            >
              {copied ? "скопировано" : "копировать"}
            </button>
            <button
              type="button"
              onClick={() => setSecret(null)}
              className="shrink-0 rounded-md px-2 py-1 text-xs text-warning hover:bg-warning/10"
            >
              скрыть
            </button>
          </div>
        </div>
      )}

      <form onSubmit={createKey} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">
          Название
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={120}
            placeholder="CI / отчёты"
            className="mt-1 block w-52 rounded-lg border border-border px-2 py-1.5 text-sm text-foreground"
          />
        </label>
        <label className="text-xs text-muted-foreground">
          Запросов в минуту
          <input
            type="number"
            value={rateLimit}
            min={1}
            max={600}
            onChange={(event) => setRateLimit(Number(event.target.value))}
            className="mt-1 block w-28 rounded-lg border border-border px-2 py-1.5 text-sm text-foreground"
          />
        </label>
        <button
          type="submit"
          disabled={pending || name.trim().length === 0}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {pending ? "…" : "Создать ключ"}
        </button>
      </form>

      <ul className="mt-4 divide-y divide-border">
        {active.length === 0 && (
          <li className="py-3 text-sm text-muted-foreground">Активных ключей нет.</li>
        )}
        {active.map((key) => (
          <li key={key.id} className="flex items-start justify-between gap-4 py-3">
            <div>
              <div className="text-sm font-medium text-foreground/90">
                {key.name}{" "}
                <code className="text-xs font-normal text-muted-foreground">{key.prefix}…</code>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                scopes: {key.scopes.join(", ")} · {key.rateLimit} запросов/мин ·
                последнее использование: {formatDate(key.lastUsedAt)}
              </p>
              {showOwner && key.ownerEmail && (
                <p className="mt-1 text-xs text-muted-foreground">владелец: {key.ownerEmail}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => revokeKey(key.id)}
              disabled={pending}
              className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground/80 hover:bg-muted disabled:opacity-50"
            >
              Отозвать
            </button>
          </li>
        ))}
      </ul>

      {revoked.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Отозванные ключи ({revoked.length})
          </summary>
          <ul className="mt-2 divide-y divide-border">
            {revoked.map((key) => (
              <li key={key.id} className="flex items-center justify-between gap-4 py-2">
                <span className="text-xs text-muted-foreground">
                  {key.name} <code>{key.prefix}…</code>
                  {showOwner && key.ownerEmail ? ` · ${key.ownerEmail}` : ""}
                </span>
                <span className="text-xs text-muted-foreground">
                  создан {formatDate(key.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
