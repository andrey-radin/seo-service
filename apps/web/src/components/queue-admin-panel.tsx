"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ui/feedback";
import { formatMskDateTime } from "@/lib/datetime";

/**
 * §25 «Queue»: очередь заданий, DLQ и архив.
 *
 * Мёртвые задания (DLQ) показаны отдельно: они не потеряны, их можно
 * вернуть в очередь (retry). В payload нет секретов — только смета и ссылки.
 */

export interface AdminJobView {
  id: string;
  runId: string;
  kind: string;
  status: string;
  lane: string;
  method: string | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveRowView {
  id: string;
  status: string;
  archivedReason: string | null;
  archivedAt: string;
}

interface Props {
  initialJobs: AdminJobView[];
  initialArchive: ArchiveRowView[];
}

const STATUS_LABELS: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  paused: "Пауза",
  done: "Готово",
  failed: "Ошибка",
  dead: "Мёртвое (DLQ)",
  cancelled: "Отменено",
};

const STATUS_COLOR: Record<string, string> = {
  queued: "text-muted-foreground",
  running: "text-info",
  paused: "text-muted-foreground",
  done: "text-success",
  failed: "text-danger",
  dead: "text-danger font-semibold",
  cancelled: "text-muted-foreground",
};

export function QueueAdminPanel({ initialJobs, initialArchive }: Props) {
  const router = useRouter();
  const feedback = useFeedback();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  async function act(action: "retry" | "discard", job: AdminJobView): Promise<void> {
    const label = action === "retry" ? "вернуть в очередь" : "отменить";
    const confirmed = await feedback.confirm({
      title: `Задание ${job.id.slice(0, 8)}…`,
      description: `Действие: ${label}.`,
      confirmLabel: action === "retry" ? "Вернуть" : "Отменить задание",
      tone: action === "discard" ? "danger" : "default",
    });
    if (!confirmed) return;
    setPending(`${action}:${job.id}`);
    setError(null);
    try {
      const response = await fetch("/api/admin/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, jobId: job.id }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось выполнить операцию.");
        return;
      }
      feedback.toast(action === "retry" ? "Задание возвращено в очередь" : "Задание отменено", "success");
      router.refresh();
    } catch {
      setError("Сетевая ошибка.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Очередь заданий</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Состояние очереди воркера: живые задания, мёртвые (DLQ) и архив.
        Мёртвые — это те, что исчерпали повторы; они не потеряны и их можно
        вернуть в очередь после разбора причины.
      </p>

      {error && (
        <p className="mt-4 rounded bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
      )}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Живая очередь</h2>
        {initialJobs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">В очереди пусто.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {initialJobs.map((job) => (
              <li key={job.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-sm ${STATUS_COLOR[job.status] ?? ""}`}>
                        {STATUS_LABELS[job.status] ?? job.status}
                      </span>
                      <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        {job.kind}
                      </span>
                      <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        {job.lane}
                        {job.method ? ` / ${job.method}` : ""}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        попыток {job.attempts}/{job.maxAttempts}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      job {job.id.slice(0, 8)}… · run {job.runId.slice(0, 8)}…
                    </p>
                    {job.lastError && (
                      <p className="mt-1 text-xs text-danger">{job.lastError}</p>
                    )}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      обновлено: {formatMskDateTime(job.updatedAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {job.status === "dead" && (
                      <button
                        type="button"
                        onClick={() => void act("retry", job)}
                        disabled={pending !== null}
                        className="rounded-md bg-muted px-3 py-1 text-sm text-white disabled:opacity-50"
                      >
                        Вернуть в очередь
                      </button>
                    )}
                    {(job.status === "queued" || job.status === "paused") && (
                      <button
                        type="button"
                        onClick={() => void act("discard", job)}
                        disabled={pending !== null}
                        className="rounded-md border border-danger/30 px-3 py-1 text-sm text-danger disabled:opacity-50"
                      >
                        Отменить
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Архив</h2>
        {initialArchive.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Архив пуст.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {initialArchive.map((row) => (
              <li key={row.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                <div>
                  <span className={STATUS_COLOR[row.status] ?? ""}>
                    {STATUS_LABELS[row.status] ?? row.status}
                  </span>
                  {row.archivedReason && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      ({row.archivedReason})
                    </span>
                  )}
                  <p className="mt-0.5 font-mono text-xs text-muted-foreground">job {row.id.slice(0, 8)}…</p>
                </div>
                <span className="text-xs text-muted-foreground">
                  {formatMskDateTime(row.archivedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
