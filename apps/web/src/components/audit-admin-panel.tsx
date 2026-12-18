"use client";

import { useState } from "react";
import { formatMskDateTime } from "@/lib/datetime";

/**
 * §25 «Audit»: журнал действий. Это read-only представление: записи не
 * редактируются и не удаляются — они нужны для разбора инцидентов.
 */

export interface AuditEntryView {
  id: string;
  userId: string | null;
  action: string;
  target: string;
  ip: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}

interface Props {
  initialEntries: AuditEntryView[];
}

export function AuditAdminPanel({ initialEntries }: Props) {
  const [filter, setFilter] = useState("");

  const filtered = filter
    ? initialEntries.filter(
        (entry) =>
          entry.action.includes(filter) || entry.target.includes(filter),
      )
    : initialEntries;

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Журнал аудита</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Кто и что менял в системе: пользователи, лимиты, интеграции, очередь,
        настройки моделей. Журнал read-only — записи не редактируются и не удаляются.
        Секретов здесь нет.
      </p>

      <div className="mt-4 max-w-md">
        <input
          type="text"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Фильтр по действию или объекту…"
          className="w-full rounded-lg border border-border px-3 py-1 text-sm"
        />
      </div>

      <section className="mt-4 rounded-lg border border-border bg-card p-4">
        {filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">Записей нет.</p>
        ) : (
          <ul className="divide-y divide-border">
            {filtered.map((entry) => (
              <li key={entry.id} className="py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-sm text-foreground">{entry.action}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatMskDateTime(entry.createdAt)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="font-mono">объект: {entry.target}</span>
                  <span className="font-mono">
                    {entry.userId ? `пользователь: ${entry.userId}` : "система"}
                  </span>
                  {entry.ip && <span>IP: {entry.ip}</span>}
                </div>
                {Object.keys(entry.meta).length > 0 && (
                  <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-[11px] leading-4 text-muted-foreground">
                    {JSON.stringify(entry.meta, null, 2)}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
