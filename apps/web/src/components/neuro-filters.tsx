"use client";

import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * Фильтры GEO-дашборда и графиков: период, движок, набор промптов.
 * Состояние живёт в query-параметрах, поэтому ссылку можно сохранить.
 */

export interface NeuroFilterOption {
  value: string;
  label: string;
}

export default function NeuroFilters({
  projectId,
  periods,
  engines,
  sets,
  period,
  engine,
  setId,
}: {
  projectId: string;
  periods: readonly NeuroFilterOption[];
  engines: readonly NeuroFilterOption[];
  sets: readonly NeuroFilterOption[];
  period: string;
  engine: string;
  setId: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function update(key: string, value: string): void {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const qs = next.toString();
    router.replace((qs ? `${pathname}?${qs}` : pathname) as Route);
  }

  const selectClass =
    "mt-1 block rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground";

  return (
    <div
      role="group"
      aria-label="Фильтры GEO"
      className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3"
    >
      <label className="text-xs text-muted-foreground">
        Период
        <select className={selectClass} value={period} onChange={(event) => update("period", event.target.value)}>
          {periods.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label className="text-xs text-muted-foreground">
        Движок
        <select className={selectClass} value={engine} onChange={(event) => update("engine", event.target.value)}>
          <option value="">Все движки</option>
          {engines.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label className="text-xs text-muted-foreground">
        Набор промптов
        <select className={selectClass} value={setId} onChange={(event) => update("set", event.target.value)}>
          <option value="">Все наборы</option>
          {sets.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <p className="text-xs text-muted-foreground">
        Фильтры применяются к дашборду и графикам; ссылку с ними можно сохранить.
      </p>
      <a
        href={`/api/projects/${projectId}/neuro-export?${searchParams.toString()}`}
        className="ml-auto text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        Экспорт CSV
      </a>
    </div>
  );
}
