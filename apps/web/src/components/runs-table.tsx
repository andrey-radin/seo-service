"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";
import { StatusBadge } from "@/components/status-badge";
import { Card } from "@/components/ui/card";
import { RUN_STATUS_LABELS } from "@/lib/run-status";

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
export default function RunsTable({ rows }: { rows: RunRowView[] }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [project, setProject] = useState("all");

  const statuses = useMemo(
    () => Array.from(new Set(rows.map((row) => row.status))),
    [rows],
  );
  const projects = useMemo(
    () => Array.from(new Set(rows.map((row) => row.projectName).filter((name): name is string => Boolean(name)))),
    [rows],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (status === "all" || row.status === status) &&
        (project === "all" || row.projectName === project) &&
        (needle === "" ||
          `${row.toolLabel} ${row.projectName ?? ""} ${row.kindLabel}`.toLowerCase().includes(needle)),
    );
  }, [rows, query, status, project]);

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          name="run-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по инструменту или проекту"
          aria-label="Поиск запусков"
          className="w-full max-w-sm rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
        <select
          name="run-status"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="Фильтр по статусу"
          className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        >
          <option value="all">Все статусы</option>
          {statuses.map((value) => (
            <option key={value} value={value}>
              {RUN_STATUS_LABELS[value] ?? value}
            </option>
          ))}
        </select>
        {projects.length > 0 && (
          <select
            name="run-project"
            value={project}
            onChange={(event) => setProject(event.target.value)}
            aria-label="Фильтр по проекту"
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          >
            <option value="all">Все проекты</option>
            {projects.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <span className="text-xs text-muted-foreground">
          Показано: {visible.length} из {rows.length}
        </span>
      </div>

      {visible.length === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
          Ничего не найдено — измените фильтры.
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
              {visible.map((row) => (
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
    </div>
  );
}
