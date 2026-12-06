"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const ACTIONS = [
  {
    id: "project_report",
    label: "DOCX-отчёт проекта",
    hint: "Сводка для пересылки: скоры, находки, нейро-видимость, источники, TO DO.",
  },
  {
    id: "weekly_digest",
    label: "Еженедельный дайджест",
    hint: "Дельты за 7 дней: diff аудита, позиции, нейро-метрики, приоритеты + уведомление.",
  },
] as const;

/** Кнопки постановки отчётов проекта в очередь (project_report / weekly_digest). */
export default function ProjectReportActions({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(toolId: string): Promise<void> {
    setPending(toolId);
    setError(null);
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "tool",
          id: toolId,
          projectId,
          input: { projectId },
        }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось запустить отчёт");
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
    <div className="mt-4 flex flex-wrap items-center gap-3">
      {ACTIONS.map((action) => (
        <button
          key={action.id}
          type="button"
          title={action.hint}
          disabled={pending !== null}
          onClick={() => void run(action.id)}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50"
        >
          {pending === action.id ? "Формируем…" : action.label}
        </button>
      ))}
      {error && <span className="text-sm text-red-400">{error}</span>}
    </div>
  );
}
