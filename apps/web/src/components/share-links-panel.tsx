"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * §5.1 F6 (гостевой доступ): список ссылок и создание ссылки на отчёт.
 *
 * Секрет (`token`) возвращается только один раз в ответе создания; список
 * показывает безопасные метаданные.
 */

export interface ShareLinkView {
  id: string;
  targetType: string;
  targetId: string;
  allowDownload: boolean;
  createdByEmail: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  lastViewAt: string | null;
}

function fmt(value: string | null): string {
  return value ? new Date(value).toLocaleString("ru-RU") : "нет";
}

export default function ShareLinksPanel({
  links,
  showOwner,
}: {
  links: ShareLinkView[];
  showOwner: boolean;
}) {
  const router = useRouter();
  const [targetId, setTargetId] = useState("");
  const [password, setPassword] = useState("");
  const [ttlDays, setTtlDays] = useState("7");
  const [createdLink, setCreatedLink] = useState<{ link: string; token: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType: "report",
          targetId: targetId.trim(),
          password: password.trim() || null,
          allowDownload: true,
          ttlMs: Number(ttlDays) * 24 * 60 * 60_000,
        }),
      });
      const data = (await response.json()) as { token?: string; link?: string; error?: string };
      if (!response.ok || !data.token) {
        setError(data.error ?? "Не удалось создать ссылку");
        return;
      }
      setCreatedLink({ token: data.token, link: data.link ?? "" });
      setTargetId("");
      setPassword("");
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/shares", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setError(data.error ?? "Не удалось отозвать ссылку");
        return;
      }
      setCreatedLink(null);
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
      <h2 className="text-base font-medium text-zinc-500">Гостевой доступ по ссылкам (F6)</h2>
      <p className="mt-2 text-xs text-zinc-500">
        Публичная ссылка на отчёт: пароль по желанию, срок ограничивается автоматически.
        Секрет показывается один раз; список содержит только метаданные.
      </p>

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {createdLink && (
        <p className="mt-2 text-sm text-amber-900">
          Ссылка (сохраните её — повторно не покажется):{" "}
          <a href={createdLink.link} className="underline">
            {createdLink.link}
          </a>
        </p>
      )}

      <form onSubmit={create} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
        <label className="text-xs text-zinc-600">
          ID отчёта
          <input
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            placeholder="uuid отчёта"
            className="mt-1 block w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm text-zinc-900"
          />
        </label>
        <label className="text-xs text-zinc-600">
          Пароль
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="по желанию"
            className="mt-1 block w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm text-zinc-900"
          />
        </label>
        <label className="text-xs text-zinc-600">
          Срок, дн.
          <input
            type="number"
            min={1}
            max={30}
            value={ttlDays}
            onChange={(event) => setTtlDays(event.target.value)}
            className="mt-1 block w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm text-zinc-900"
          />
        </label>
        <button
          type="submit"
          disabled={pending || !targetId.trim()}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {pending ? "…" : "Создать ссылку"}
        </button>
      </form>

      <ul className="mt-4 divide-y divide-zinc-100">
        {links.length === 0 && (
          <li className="py-3 text-sm text-zinc-500">Ссылок нет.</li>
        )}
        {links.map((link) => (
          <li key={link.id} className="flex items-start justify-between gap-4 py-3">
            <div>
              <div className="text-sm font-medium text-zinc-800">
                Отчёт · {link.targetId}
              </div>
              <p className="mt-1 text-xs text-zinc-600">
                до {fmt(link.expiresAt)} · просмотров: {link.viewCount} ·
                последний: {fmt(link.lastViewAt)}
                {link.revokedAt ? ` · отозвано: ${fmt(link.revokedAt)}` : ""}
                {showOwner && link.createdByEmail ? ` · ${link.createdByEmail}` : ""}
              </p>
            </div>
            {!link.revokedAt && (
              <button
                type="button"
                onClick={() => revoke(link.id)}
                disabled={pending}
                className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
              >
                Отозвать
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
