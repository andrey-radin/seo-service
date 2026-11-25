"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Согласия §25: по каждому пункту — отдельное явное действие. */
export interface AcceptanceItem {
  kind: string;
  titleRu: string;
  descriptionRu: string;
  blocksRu: string;
}

export default function AcceptancesPanel({
  accepted,
  items,
}: {
  accepted: string[];
  items: AcceptanceItem[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const acceptedSet = new Set(accepted);

  async function toggle(kind: string, isAccepted: boolean) {
    setPending(kind);
    setError(null);
    try {
      const response = await fetch("/api/acceptances", {
        method: isAccepted ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось сохранить согласие");
        return;
      }
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
      <h2 className="text-base font-medium text-zinc-500">Согласия и риски (§25)</h2>
      <p className="mt-2 text-xs text-zinc-500">
        Без согласия соответствующие инструменты не запускаются: постановка
        запуска падает с ошибкой «требуется принятие рисков».
      </p>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <ul className="mt-4 divide-y divide-zinc-100">
        {items.map((item) => {
          const isAccepted = acceptedSet.has(item.kind);
          return (
            <li key={item.kind} className="flex items-start justify-between gap-4 py-3">
              <div>
                <div className="text-sm font-medium text-zinc-800">{item.titleRu}</div>
                <p className="mt-1 text-xs text-zinc-600">{item.descriptionRu}</p>
                <p className="mt-1 text-xs text-zinc-400">Блокирует: {item.blocksRu}</p>
              </div>
              <button
                type="button"
                onClick={() => toggle(item.kind, isAccepted)}
                disabled={pending !== null}
                className={`shrink-0 rounded-md px-3 py-1.5 text-xs text-white disabled:opacity-50 ${
                  isAccepted ? "bg-zinc-400 hover:bg-zinc-500" : "bg-emerald-600 hover:bg-emerald-500"
                }`}
              >
                {pending === item.kind ? "…" : isAccepted ? "Отозвать" : "Принять"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
