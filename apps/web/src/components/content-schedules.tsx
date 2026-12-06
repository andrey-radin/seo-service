"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { ContentItemView, ContentScheduleView, PublicationTargetView } from "@/lib/content-view";
import {
  scheduleStatusLabel,
  scheduleStatusTone,
  submitContentSchedule,
  type ContentScheduleForm,
} from "@/lib/content-schedules-view";

export { submitContentSchedule } from "@/lib/content-schedules-view";

const inputClass = "mt-1 w-full rounded-md border border-border px-3 py-2 disabled:bg-muted";
const primaryClass = "rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50";
const secondaryClass = "rounded-md border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";
const SCHEDULE_KIND_LABELS: Record<string, string> = {
  content_produce: "производство",
  content_release: "публикация",
  monitoring: "мониторинг",
  neuro_monitoring: "нейро-мониторинг",
  digest_weekly: "дайджест",
};

const toneClasses = {
  emerald: "bg-emerald-500/10 text-emerald-300",
  amber: "bg-amber-500/10 text-amber-300",
  zinc: "bg-muted text-foreground/80",
};

const SCHEDULE_PRESETS: Array<{ label: string; cron: string; timezone: string }> = [
  { label: "Каждый день в 09:00", cron: "0 9 * * *", timezone: "Europe/Moscow" },
  { label: "Каждый день в 18:00", cron: "0 18 * * *", timezone: "Europe/Moscow" },
  { label: "Раз в неделю, понедельник 09:00", cron: "0 9 * * 1", timezone: "Europe/Moscow" },
  { label: "Дважды в неделю, среда и пятница 09:00", cron: "0 9 * * 3,5", timezone: "Europe/Moscow" },
  { label: "Раз в месяц, 1-го числа 09:00", cron: "0 9 1 * *", timezone: "Europe/Moscow" },
  { label: "Каждые 6 часов", cron: "0 */6 * * *", timezone: "Europe/Moscow" },
];

function emptyForm(): ContentScheduleForm {
  return {
    toolId: "content_refresh",
    brand: "",
    topic: "",
    slug: "",
    primaryUrl: "",
    contentId: "",
    refreshFromVersionId: "",
    refreshReason: "",
    versionId: "",
    targetId: "",
    operation: "publish",
    cron: "0 9 * * *",
    timezone: "Europe/Moscow",
    status: "active",
  };
}

export function ContentSchedules({ projectId, initialSchedules, items, targets }: {
  projectId: string;
  initialSchedules: ContentScheduleView[];
  items: ContentItemView[];
  targets: PublicationTargetView[];
}) {
  const router = useRouter();
  const [schedules, setSchedules] = useState(initialSchedules);
  const [form, setForm] = useState<ContentScheduleForm>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const producerMode = form.toolId !== "content_release";

  function update(name: string, value: string) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const created = await submitContentSchedule({ projectId, form });
      setSchedules((current) => [created, ...current.filter((schedule) => schedule.id !== created.id)]);
      setForm(emptyForm());
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(schedule: ContentScheduleView, status: "active" | "paused" | "disabled") {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/content/schedules/${schedule.id}`, {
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

  return (
    <section className="mt-8 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-semibold text-foreground">Расписания контента</h2>
          <p className="mt-1 text-sm text-muted-foreground">План замораживается при создании. Resume считает следующее запуск заново. Новые статьи создаются ручным запуском; расписание обновляет существующую версию.</p>
        </div>
        <span className="text-xs text-muted-foreground">Частота — из списка или свой cron</span>
      </div>

      <form className="mt-4 grid gap-3 md:grid-cols-3" onSubmit={create}>
        <label className="text-sm text-foreground/80">Сценарий
          <select className={inputClass} name="toolId" value={form.toolId} onChange={(event) => update("toolId", event.target.value)}>
            <option value="content_refresh">Обновление статьи</option>
            <option value="content_release">Публикация / откат</option>
          </select>
        </label>
        {producerMode && <>
          <label className="text-sm text-foreground/80">Бренд
            <input className={inputClass} name="brand" required value={form.brand} onChange={(event) => update("brand", event.target.value)} />
          </label>
          <label className="text-sm text-foreground/80">Тема
            <input className={inputClass} name="topic" required value={form.topic} onChange={(event) => update("topic", event.target.value)} />
          </label>
          <label className="text-sm text-foreground/80">Slug
            <input className={inputClass} name="slug" required value={form.slug} onChange={(event) => update("slug", event.target.value)} />
          </label>
          <label className="text-sm text-foreground/80">Primary URL (необязательно)
            <input className={inputClass} name="primaryUrl" type="url" value={form.primaryUrl} onChange={(event) => update("primaryUrl", event.target.value)} />
          </label>
        </>}
        {form.toolId !== "content_produce" && <label className="text-sm text-foreground/80">Статья
          <select className={inputClass} name="contentId" required value={form.contentId} onChange={(event) => update("contentId", event.target.value)}>
            <option value="">Выберите статью</option>
            {items.map((item) => <option key={item.id} value={item.id}>{item.title ?? item.slug}</option>)}
          </select>
        </label>}
        {form.toolId === "content_refresh" && <>
          <label className="text-sm text-foreground/80">Исходная версия (UUID)
            <input className={inputClass} name="refreshFromVersionId" required value={form.refreshFromVersionId} onChange={(event) => update("refreshFromVersionId", event.target.value)} />
          </label>
          <label className="text-sm text-foreground/80">Причина обновления
            <input className={inputClass} name="refreshReason" required value={form.refreshReason} onChange={(event) => update("refreshReason", event.target.value)} />
          </label>
        </>}
        {form.toolId === "content_release" && <>
          <label className="text-sm text-foreground/80">Точная версия (UUID)
            <input className={inputClass} name="versionId" required value={form.versionId} onChange={(event) => update("versionId", event.target.value)} />
          </label>
          <label className="text-sm text-foreground/80">Цель публикации
            <select className={inputClass} name="targetId" required value={form.targetId} onChange={(event) => update("targetId", event.target.value)}>
              <option value="">Выберите цель</option>
              {targets.filter((target) => target.enabled).map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
            </select>
          </label>
          <label className="text-sm text-foreground/80">Операция
            <select className={inputClass} name="operation" value={form.operation} onChange={(event) => update("operation", event.target.value)}>
              <option value="publish">Публикация</option>
              <option value="rollback">Откат</option>
            </select>
          </label>
        </>}
        <label className="text-sm text-foreground/80">Расписание
          <select
            className={inputClass}
            value=""
            onChange={(event) => {
              const preset = SCHEDULE_PRESETS[Number(event.target.value)];
              if (preset) setForm((current) => ({ ...current, cron: preset.cron, timezone: preset.timezone }));
            }}
          >
            <option value="">Своё расписание…</option>
            {SCHEDULE_PRESETS.map((preset, index) => (
              <option key={preset.label} value={index}>{preset.label}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-foreground/80">Cron
          <input className={inputClass} name="cron" required value={form.cron} onChange={(event) => update("cron", event.target.value)} />
        </label>
        <label className="text-sm text-foreground/80">Timezone
          <input className={inputClass} name="timezone" required value={form.timezone} onChange={(event) => update("timezone", event.target.value)} />
        </label>
        <label className="text-sm text-foreground/80">Начальный статус
          <select className={inputClass} name="status" value={form.status} onChange={(event) => update("status", event.target.value)}>
            <option value="active">Активно</option>
            <option value="paused">Приостановлено</option>
          </select>
        </label>
        <div className="md:col-span-3">
          <button className={primaryClass} type="submit" disabled={saving}>Создать расписание</button>
        </div>
      </form>

      {error && <p role="alert" className="mt-3 text-sm text-red-400">{error}</p>}

      <div className="mt-5 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground"><tr><th className="py-2">ID / сценарий</th><th>Расписание</th><th>Следующий запуск</th><th>Статус</th><th>Действия</th></tr></thead>
          <tbody>
            {schedules.map((schedule) => <tr key={schedule.id} className="border-t border-border">
              <td className="py-3"><div className="font-mono text-xs">{schedule.id}</div><div>{SCHEDULE_KIND_LABELS[schedule.kind] ?? schedule.kind}</div></td>
              <td><div>{schedule.cron}</div><div className="text-xs text-muted-foreground">{schedule.timezone}</div></td>
              <td>{new Date(schedule.nextRunAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}</td>
              <td><span className={`rounded-full px-2 py-1 text-xs ${toneClasses[scheduleStatusTone(schedule)]}`}>{scheduleStatusLabel(schedule)}</span></td>
              <td>
                <div className="flex gap-2">
                  {schedule.status === "active" && <button className={secondaryClass} disabled={saving} onClick={() => changeStatus(schedule, "paused")}>Пауза</button>}
                  {schedule.status === "paused" && <button className={secondaryClass} disabled={saving} onClick={() => changeStatus(schedule, "active")}>Возобновить</button>}
                  {schedule.status !== "disabled" && <button className={secondaryClass} disabled={saving} onClick={() => changeStatus(schedule, "disabled")}>Отключить</button>}
                </div>
              </td>
            </tr>)}
            {schedules.length === 0 && <tr><td colSpan={5} className="py-4 text-muted-foreground">Расписаний пока нет.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default ContentSchedules;
