"use client";

import { useState } from "react";
import type { SharePublicView } from "@/lib/share-public";

/**
 * §5.1 F6 (гостевой доступ): публичная страница ссылки `/share/<token>`.
 *
 * Сначала сервер уже зачёл просмотр для ссылок без пароля. Для парольных —
 * форма проверки; POST `/api/shares/token/<token>`.
 */

function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "нет даты";
  return new Date(value).toLocaleString("ru-RU");
}

export default function SharePublicLink({
  token,
  initial,
}: {
  token: string;
  initial: SharePublicView;
}) {
  const [view, setView] = useState<SharePublicView>(initial);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/shares/token/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await response.json()) as { data?: SharePublicView; error?: string };
      if (!response.ok || !data.data) {
        setError(data.error ?? "Ссылка недоступна");
        return;
      }
      setView(data.data);
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(false);
    }
  }

  if (view.target) {
    const target = view.target;
    return (
      <section className="mt-4 text-sm text-zinc-900">
        <h1 className="text-lg font-semibold text-zinc-800">{target.template}</h1>
        <ul className="mt-3 space-y-1 text-zinc-600">
          <li>Формат: {target.format}</li>
          <li>Создано: {formatDate(target.createdAt)}</li>
          {target.path ? <li>Файл: {target.path}</li> : null}
        </ul>
      </section>
    );
  }

  return (
    <form onSubmit={submitPassword} className="mt-4 space-y-3">
      <label className="block text-sm text-zinc-700">
        Пароль от ссылки
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          className="mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900"
        />
      </label>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        type="submit"
        disabled={pending || !password}
        className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {pending ? "Проверка…" : "Открыть"}
      </button>
    </form>
  );
}
