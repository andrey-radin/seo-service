import Link from "next/link";
import type { Route } from "next";
import type { RunFilters } from "@/lib/run-history";
import { StatusBadge } from "@/components/status-badge";
import { Card } from "@/components/ui/card";
import { HISTORY_STATUSES, RUN_STATUS_LABELS } from "@/lib/run-status";

/** Строка истории запусков; дата уже отформатирована на сервере (МСК). */
export interface RunRowView {
  id: string;
  toolLabel: string;
  kindLabel: string;
  status: string;
  createdAtLabel: string;
  durationSec: number | null;
  creditsUsed: number;
  creditsReserved: number;
  degradations: string[];
  projectName: string | null;
}

/** Таблица запусков с фильтрами по статусу, проекту и тексту. */
export default function RunsTable({ rows, filters, projects, hasNext }: {
  rows: RunRowView[];
  filters: RunFilters;
  projects: { id: string; name: string; domain: string }[];
  hasNext: boolean;
}) {
  const { page, ...fields } = filters;
  const params = new URLSearchParams(Object.entries(fields).filter(([, value]) => value));
  const pageUrl = (target: number) => ({ pathname: "/runs", query: { ...Object.fromEntries(params), page: target } });

  return (
    <div className="mt-6">
      <form key={params.toString()} action="/runs" method="get" className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          name="q"
          maxLength={200}
          defaultValue={filters.q}
          placeholder="Инструмент, проект или ID запуска"
          aria-label="Поиск запусков"
          className="w-full max-w-sm rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <select
          name="status"
          defaultValue={filters.status}
          aria-label="Фильтр по статусу"
          className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        >
          <option value="">Все статусы</option>
          {HISTORY_STATUSES.map((value) => (
            <option key={value} value={value}>
              {RUN_STATUS_LABELS[value] ?? value}
            </option>
          ))}
        </select>
        {projects.length > 0 && (
          <select
            name="project"
            defaultValue={filters.project}
            aria-label="Фильтр по проекту"
            className="max-w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <option value="">Все проекты</option>
            {projects.map(({ id, name, domain }) => (
              <option key={id} value={id}>
                {name} · {domain}
              </option>
            ))}
          </select>
        )}
        {(["from", "to"] as const).map((field) => (
          <label key={field} className="text-sm text-muted-foreground">
            {field === "from" ? "С" : "По"}
            <input type="date" name={field} defaultValue={filters[field]}
              className="ml-2 rounded-lg border border-border bg-background px-2 py-2 text-foreground" />
          </label>
        ))}
        <button type="submit" className="rounded-lg bg-foreground px-4 py-2 text-sm text-background">Найти</button>
        {(params.size > 0 || page > 1) && <Link href="/runs" className="p-2 text-sm underline">Сбросить</Link>}
      </form>

      {filters.from && filters.to && filters.from > filters.to ? (
        <p role="alert" className="mt-4 text-sm text-danger">Дата начала должна быть не позже даты окончания.</p>
      ) : rows.length === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
          {params.size || page > 1 ? "Ничего не найдено — измените фильтры." : "Запусков пока нет. Запустите инструмент на карточке проекта."}
        </p>
      ) : (
        <Card className="mt-4 overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-3">Дата</th>
                <th className="px-4 py-3">Инструмент</th>
                <th className="px-4 py-3">Проект</th>
                <th className="px-4 py-3">Тип</th>
                <th className="px-4 py-3">Статус</th>
                <th className="px-4 py-3">Кредиты (израсходовано/резерв)</th>
                <th className="px-4 py-3">Деградации</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-0 hover:bg-muted">
                  <td className="px-4 py-3 text-muted-foreground">
                    {row.createdAtLabel}
                    {row.durationSec !== null && (
                      <span className="ml-1 text-xs text-muted-foreground">· {row.durationSec}с</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-medium text-foreground/90">
                    <Link href={`/runs/${row.id}` as Route} className="hover:text-success hover:underline">
                      {row.toolLabel}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{row.projectName ?? "—"}</td>
                  <td className="px-4 py-3 text-muted-foreground">{row.kindLabel}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {row.creditsUsed}/{row.creditsReserved}
                  </td>
                  <td className="px-4 py-3 text-xs text-warning">
                    {row.degradations.length > 0 ? row.degradations.join(", ") : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {(page > 1 || hasNext) && (
        <nav aria-label="Страницы истории запусков" className="mt-4 flex items-center gap-4 text-sm">
          {page > 1 && <Link rel="prev" href={pageUrl(page - 1)} className="py-2 underline">Назад</Link>}
          <span>Страница {page}</span>
          {hasNext && <Link rel="next" href={pageUrl(page + 1)} className="py-2 underline">Дальше</Link>}
        </nav>
      )}
    </div>
  );
}
