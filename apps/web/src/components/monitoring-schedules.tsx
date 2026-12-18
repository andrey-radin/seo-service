"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { ContentScheduleView } from "@/lib/content-view";
import type { ScheduleExecution } from "@/lib/schedule-history";
import { formatMskDateTime } from "@/lib/datetime";
import { RUN_STATUS_LABELS } from "@/lib/run-status";
import { scheduleStatusLabel, scheduleStatusTone } from "@/lib/content-schedules-view";

const ENGINES = [
  ["yandex", "Яндекс"],
  ["chatgpt", "ChatGPT"],
  ["deepseek", "DeepSeek"],
  ["qwen", "Qwen"],
  ["gigachat", "GigaChat"],
  ["gemini", "Gemini"],
  ["claude", "Claude"],
  ["perplexity", "Perplexity"],
  ["alisa", "Алиса"],
] as const;

const inputClass = "mt-1 w-full rounded-lg border border-border px-3 py-2";
const primaryClass = "rounded-md bg-foreground px-3 py-2 text-sm text-background hover:opacity-90 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";
const toneClasses = {
  emerald: "bg-success/10 text-success",
  amber: "bg-warning/10 text-warning",
  zinc: "bg-muted text-foreground/80",
};

function Execution({ entry }: { entry: ScheduleExecution }) {
  const status = entry.status === "planned" ? "ожидает повтора" : entry.status === "enqueued" ? "в очереди" : RUN_STATUS_LABELS[entry.status];
  const date = <time dateTime={entry.scheduledAt}>{formatMskDateTime(entry.scheduledAt)} МСК</time>;
  return (
    <div className="space-y-1 text-xs tabular-nums">
      <p className="font-medium">{entry.runId
        ? <Link href={`/runs/${entry.runId}` as Route} prefetch={false} className="underline underline-offset-2">{date}</Link>
        : date} · {status ?? entry.status}</p>
      {entry.error && <p className="text-danger">{entry.error}</p>}
      {entry.period && <p className="text-muted-foreground">{entry.period}</p>}
      {entry.report ? (
        <a className="inline-block py-1 text-success hover:underline" href={`/api/reports/${entry.report.id}/download`} download>
          Скачать {entry.report.format}
        </a>
      ) : entry.status === "done" && <p className="text-muted-foreground">Отчёт недоступен</p>}
    </div>
  );
}

function ExecutionHistory({ entries }: { entries?: ScheduleExecution[] }) {
  const [latest, ...previous] = entries ?? [];
  if (!latest) return <span className="text-xs text-muted-foreground">Запусков пока нет</span>;
  return (
    <>
      <Execution entry={latest} />
      {previous.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2 text-xs font-medium">Предыдущие запуски ({previous.length})</summary>
          <ol className="divide-y divide-border">
            {previous.map((entry) => <li key={entry.id} className="py-2"><Execution entry={entry} /></li>)}
          </ol>
        </details>
      )}
    </>
  );
}

export default function MonitoringSchedules({
  projectId,
  initialSchedules,
  history = {},
  promptSets,
  defaultRegion,
  defaultDevice,
  keywordCount,
}: {
  projectId: string;
  initialSchedules: ContentScheduleView[];
  history?: Record<string, ScheduleExecution[]>;
  promptSets: Array<{ id: string; name: string; promptCount: number }>;
  defaultRegion: string;
  defaultDevice: "desktop" | "mobile" | "tablet";
  keywordCount: number;
}) {
  const router = useRouter();
  const [schedules, setSchedules] = useState(initialSchedules);
  const [templateId, setTemplateId] = useState<"monitoring" | "neuro_monitoring" | "digest_weekly">("monitoring");
  const [frequency, setFrequency] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [time, setTime] = useState("09:30");
  const [promptSetId, setPromptSetId] = useState("");
  const [engines, setEngines] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleEngine(engine: string): void {
    setEngines((current) => current.includes(engine)
      ? current.filter((entry) => entry !== engine)
      : [...current, engine]);
  }

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const input = templateId === "monitoring"
      ? { periodDays: 28, region: defaultRegion, device: defaultDevice, engine: "yandex", method: "auto" }
      : templateId === "neuro_monitoring"
        ? { promptSetId, engines, region: defaultRegion }
        : {};
    try {
      const response = await fetch(`/api/projects/${projectId}/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId,
          input,
          frequency: templateId === "digest_weekly" ? "weekly" : frequency,
          time,
          timezone: "Europe/Moscow",
          status: "active",
        }),
      });
      const data = await response.json() as { schedule?: ContentScheduleView; error?: string };
      if (!response.ok || !data.schedule) throw new Error(data.error ?? "Не удалось создать расписание");
      setSchedules((current) => [data.schedule!, ...current.filter((schedule) => schedule.id !== data.schedule!.id)]);
      setPromptSetId("");
      setEngines([]);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(schedule: ContentScheduleView, status: "active" | "paused" | "disabled"): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/schedules/${schedule.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await response.json() as { schedule?: ContentScheduleView; error?: string };
      if (!response.ok || !data.schedule) throw new Error(data.error ?? "Не удалось изменить расписание");
      setSchedules((current) => current.map((entry) => entry.id === schedule.id ? data.schedule! : entry));
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  const neuroInvalid = templateId === "neuro_monitoring" && (!promptSetId || engines.length === 0);

  return (
    <section className="mt-6 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-foreground">Регулярные проверки</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Проверки используют параметры, сохранённые при создании расписания. Время указано по Москве.
          </p>
        </div>
        <span className="text-xs text-muted-foreground">
          Фраз в семантике: {keywordCount}
          {keywordCount === 0 && (
            <>
              {" — "}
              <Link
                href={`/scenarios/semantics?project=${projectId}` as Route}
                className="text-success hover:underline"
              >
                собрать семантику
              </Link>
            </>
          )}
        </span>
      </div>

      <form className="mt-4 grid gap-3 md:grid-cols-3" onSubmit={create}>
        <label className="text-sm text-foreground/80">Что проверять
          <select className={inputClass} value={templateId} onChange={(event) => setTemplateId(event.target.value as typeof templateId)}>
            <option value="monitoring">Мониторинг сайта</option>
            <option value="neuro_monitoring">Нейро-видимость</option>
            <option value="digest_weekly">Еженедельный дайджест</option>
          </select>
        </label>
        {templateId === "neuro_monitoring" && (
          <label className="text-sm text-foreground/80">Набор промптов
            <select className={inputClass} value={promptSetId} onChange={(event) => setPromptSetId(event.target.value)} required>
              <option value="">Выберите набор</option>
              {promptSets.map((set) => <option key={set.id} value={set.id}>{set.name} · {set.promptCount}</option>)}
            </select>
          </label>
        )}
        <label className="text-sm text-foreground/80">Частота
          <select className={inputClass} value={templateId === "digest_weekly" ? "weekly" : frequency} disabled={templateId === "digest_weekly"} onChange={(event) => setFrequency(event.target.value as typeof frequency)}>
            <option value="daily">Ежедневно</option>
            <option value="weekly">Еженедельно</option>
            <option value="monthly">Ежемесячно</option>
          </select>
        </label>
        <label className="text-sm text-foreground/80">Время (МСК)
          <input className={inputClass} type="time" value={time} onChange={(event) => setTime(event.target.value)} required />
        </label>
        {templateId === "neuro_monitoring" && (
          <fieldset className="md:col-span-3">
            <legend className="text-sm text-foreground/80">Нейросети</legend>
            <div className="mt-2 flex flex-wrap gap-3">
              {ENGINES.map(([engine, label]) => (
                <label key={engine} className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input type="checkbox" value={engine} checked={engines.includes(engine)} onChange={() => toggleEngine(engine)} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="md:col-span-3">
          <button className={primaryClass} type="submit" disabled={saving || neuroInvalid}>Создать расписание</button>
        </div>
      </form>

      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}

      <div className="mt-5 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground"><tr><th className="py-2">Сценарий</th><th>Расписание</th><th>Следующий запуск</th><th>Статус расписания</th><th>Последний запуск</th><th>Действия</th></tr></thead>
          <tbody>
            {schedules.map((schedule) => (
              <tr key={schedule.id} className="border-t border-border">
                <td className="py-3">{schedule.kind === "neuro_monitoring" ? "Нейро-видимость" : schedule.kind === "digest_weekly" ? "Еженедельный дайджест" : "Мониторинг сайта"}</td>
                <td><div>{schedule.cron}</div><div className="text-xs text-muted-foreground">{schedule.timezone}</div></td>
                <td className="tabular-nums">{schedule.status === "active" && schedule.nextRunAt ? formatMskDateTime(schedule.nextRunAt) : "—"}</td>
                <td><span className={`rounded-full px-2 py-1 text-xs ${toneClasses[scheduleStatusTone(schedule)]}`}>{scheduleStatusLabel(schedule)}</span></td>
                <td className="min-w-48 px-2 py-3"><ExecutionHistory entries={history[schedule.id]} /></td>
                <td>
                  <div className="flex gap-2">
                    {schedule.status === "active" && <button className={secondaryClass} disabled={saving} onClick={() => void changeStatus(schedule, "paused")}>Пауза</button>}
                    {schedule.status === "paused" && <button className={secondaryClass} disabled={saving} onClick={() => void changeStatus(schedule, "active")}>Возобновить</button>}
                    {schedule.status !== "disabled" && <button className={secondaryClass} disabled={saving} onClick={() => void changeStatus(schedule, "disabled")}>Отключить</button>}
                  </div>
                </td>
              </tr>
            ))}
            {schedules.length === 0 && <tr><td colSpan={6} className="py-4 text-muted-foreground">Регулярных проверок пока нет.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
