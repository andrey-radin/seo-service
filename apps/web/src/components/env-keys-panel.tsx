"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * §28: панель ключей интеграций. Значения никогда не показываются — только
 * факт «настроено» + маска. Ввод пустой строки удаляет ключ из .env.
 * После сохранения нужен перезапуск dev-сервера (env читается при старте).
 */

export interface EnvKeyView {
  name: string;
  description: string;
  configured: boolean;
  masked: string | null;
}

export default function EnvKeysPanel({ initialKeys }: { initialKeys: EnvKeyView[] }) {
  const router = useRouter();
  const [keys, setKeys] = useState(initialKeys);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function setDraft(name: string, value: string) {
    setDrafts((prev) => ({ ...prev, [name]: value }));
  }

  async function save() {
    const values: Record<string, string> = {};
    for (const [name, value] of Object.entries(drafts)) {
      if (value.trim() !== "" || value === " ") values[name] = value;
    }
    // Отправляем только заполненные поля; пустые черновики игнорируем.
    const toSend: Record<string, string> = {};
    for (const [name, value] of Object.entries(drafts)) {
      if (value.trim() !== "") toSend[name] = value.trim();
    }
    if (Object.keys(toSend).length === 0) {
      setError("Нечего сохранять: заполните хотя бы одно поле.");
      return;
    }
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/env-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: toSend }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        changed?: string[];
      };
      if (!response.ok) {
        setError(data.error ?? "Ошибка сохранения");
        setPending(false);
        return;
      }
      setNotice(
        `Сохранено: ${(data.changed ?? []).join(", ")}. Перезапустите dev-сервер, чтобы ключи подхватились.`,
      );
      setDrafts({});
      const refreshed = await fetch("/api/admin/env-keys");
      if (refreshed.ok) {
        const body = (await refreshed.json()) as { keys: EnvKeyView[] };
        setKeys(body.keys);
      }
      router.refresh();
    } catch {
      setError("Ошибка сети");
    }
    setPending(false);
  }

  return (
    <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
      <h2 className="text-base font-medium text-zinc-500">
        Ключи интеграций <span className="text-zinc-400">· только для админа</span>
      </h2>
      <p className="mt-1 text-xs text-zinc-400">
        Значения пишутся в локальный .env (не в git) и никогда не показываются повторно.
        Оставьте поле пустым, чтобы не менять ключ.
      </p>
      <div className="mt-4 space-y-3">
        {keys.map((key) => (
          <div key={key.name} className="grid grid-cols-1 gap-1 sm:grid-cols-[1fr_2fr] sm:items-center">
            <div>
              <div className="text-sm text-zinc-700">{key.description}</div>
              <div className="text-xs text-zinc-400">
                <code>{key.name}</code>
                {" · "}
                {key.configured ? (
                  <span className="text-emerald-600">настроено ({key.masked})</span>
                ) : (
                  <span className="text-zinc-400">не задано</span>
                )}
              </div>
            </div>
            <input
              type="password"
              autoComplete="off"
              value={drafts[key.name] ?? ""}
              onChange={(event) => setDraft(key.name, event.target.value)}
              placeholder={key.configured ? "•••• (не менять)" : "ввести значение"}
              className="w-full rounded-md border border-zinc-300 px-3 py-1.5 text-sm focus:border-emerald-400 focus:outline-none"
            />
          </div>
        ))}
      </div>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {notice && <p className="mt-3 text-sm text-emerald-700">{notice}</p>}
      <button
        type="button"
        onClick={save}
        disabled={pending}
        className="mt-4 rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {pending ? "Сохраняю…" : "Сохранить ключи"}
      </button>
    </section>
  );
}
