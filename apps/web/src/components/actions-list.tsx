"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useFeedback } from "@/components/ui/feedback";
import type { ActionStatus, ActionView } from "@/lib/actions";

export interface ActionAssignee {
  id: string;
  name: string;
  email: string;
}

const statusLabels: Record<string, string> = {
  open: "Открыто",
  in_progress: "В работе",
  done: "Готово",
  ignored: "Игнорируется",
  resolved_auto: "Закрыто аудитом",
};

const nextStatus: Partial<Record<ActionStatus, { status: ActionStatus; label: string }>> = {
  open: { status: "in_progress", label: "В работу" },
  in_progress: { status: "done", label: "Завершить" },
  done: { status: "open", label: "Переоткрыть" },
  ignored: { status: "open", label: "Вернуть" },
};

export default function ActionsList({ projectId, initialActions, assignees }: {
  projectId: string;
  initialActions: ActionView[];
  assignees: ActionAssignee[];
}) {
  const router = useRouter();
  const feedback = useFeedback();
  const [actions, setActions] = useState(initialActions);
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = useMemo(() => actions.filter((action) =>
    filter === "all" || action.status === "open" || action.status === "in_progress",
  ), [actions, filter]);

  async function ignoreAction(action: ActionView) {
    const reason = await feedback.prompt({
      title: "Почему игнорируем действие?",
      description: "Причина сохранится в задаче и поможет вернуться к ней позже.",
      placeholder: "Причина",
      confirmLabel: "Игнорировать",
    });
    if (reason?.trim()) await patch(action.id, { status: "ignored", ignoreReason: reason.trim() });
  }

  async function patch(actionId: string, value: Record<string, unknown>) {
    setSavingId(actionId);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/actions/${actionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      const data = await response.json() as { action?: ActionView; error?: string; issues?: string[] };
      if (!response.ok || !data.action) {
        throw new Error(data.error ?? data.issues?.join("; ") ?? "Не удалось изменить действие");
      }
      setActions((current) => current.map((entry) => entry.id === actionId ? data.action! : entry));
      feedback.toast("Действие сохранено", "success");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <section>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setFilter("active")}
          className={`rounded-md px-3 py-1.5 text-sm ${filter === "active" ? "bg-emerald-600 text-white" : "bg-muted text-foreground/80"}`}>
          Активные
        </button>
        <button type="button" onClick={() => setFilter("all")}
          className={`rounded-md px-3 py-1.5 text-sm ${filter === "all" ? "bg-emerald-600 text-white" : "bg-muted text-foreground/80"}`}>
          Все
        </button>
        <span className="text-sm text-muted-foreground">Сначала важное: приоритет, трудоёмкость, срок</span>
      </div>
      {error && <p className="mt-3 rounded-md bg-danger/10 p-3 text-sm text-danger">{error}</p>}
      {visible.length === 0 ? (
        <p className="mt-4 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          Активных действий нет. Запустите аудит или «Советы по росту», чтобы собрать приоритеты.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {visible.map((action) => {
            const next = nextStatus[action.status as ActionStatus];
            return (
              <li key={action.id} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-medium text-foreground">{action.title}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {action.ruleId ?? action.sourceKind} · {statusLabels[action.status] ?? action.status} · приоритет {action.priority}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {next && (
                      <button type="button" disabled={savingId === action.id} onClick={() => void patch(action.id, { status: next.status })}
                        className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">
                        {next.label}
                      </button>
                    )}
                    {action.status !== "ignored" && action.status !== "done" && (
                      <button type="button" disabled={savingId === action.id} onClick={() => void ignoreAction(action)}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted">
                        Игнорировать
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-[1fr_180px_180px]">
                  <label className="text-xs text-muted-foreground">Исполнитель
                    <select value={action.assigneeId ?? ""} disabled={savingId === action.id}
                      onChange={(event) => void patch(action.id, { assigneeId: event.target.value || null })}
                      className="mt-1 w-full rounded-lg border border-border px-2 py-1.5 text-sm">
                      <option value="">Не назначен</option>
                      {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.name}</option>)}
                    </select>
                  </label>
                  <label className="text-xs text-muted-foreground">Срок
                    <input type="date" value={action.dueDate ?? ""} disabled={savingId === action.id}
                      onChange={(event) => void patch(action.id, { dueDate: event.target.value || null })}
                      className="mt-1 w-full rounded-lg border border-border px-2 py-1.5 text-sm" />
                  </label>
                  <div className="text-xs text-muted-foreground">Затронуто: <span className="font-medium text-foreground">{action.affected.length} URL</span></div>
                </div>
                {action.affected.length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-xs font-medium text-success">Список страниц</summary>
                    <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-md bg-muted p-3">
                      {action.affected.map((url, index) => (
                        <li key={`${url}:${index}`} className="break-all text-xs text-muted-foreground">
                          {url.startsWith("http") ? <a href={url} target="_blank" rel="noreferrer" className="text-success hover:underline">{url}</a> : url}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
