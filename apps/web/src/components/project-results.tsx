"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";

export interface ProjectResultRun {
  id: string;
  title: string;
  kind: string;
  status: string;
  createdAt: string;
  creditsUsed: number;
  degradations: string[];
}

export interface ProjectResultReport {
  id: string;
  title: string;
  format: string;
  createdAt: string;
  path: string | null;
  evidenceComplete: boolean;
}

const STATUS_LABELS: Record<string, string> = {
  queued: "в очереди",
  running: "выполняется",
  paused: "приостановлен",
  done: "завершён",
  completed: "завершён",
  partial: "частично",
  failed: "ошибка",
  dead: "ошибка",
  cancelled: "отменён",
};

const KIND_LABELS: Record<string, string> = {
  tool: "инструмент",
  pipeline: "сценарий",
};

function day(value: string): string {
  return value.slice(0, 10);
}

function fileName(path: string | null): string {
  if (!path) return "файл не записан";
  return path.split(/[\\/]/).pop() ?? path;
}

export default function ProjectResults({
  runs,
  reports,
}: {
  runs: ProjectResultRun[];
  reports: ProjectResultReport[];
}) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState<"all" | "runs" | "reports">("all");
  const [status, setStatus] = useState("all");
  const normalized = query.trim().toLocaleLowerCase("ru-RU");

  const visibleRuns = useMemo(() => runs.filter((run) =>
    (type === "all" || type === "runs") &&
    (status === "all" || run.status === status) &&
    (!normalized || `${run.title} ${run.kind} ${run.status}`.toLocaleLowerCase("ru-RU").includes(normalized)),
  ), [runs, type, status, normalized]);

  const visibleReports = useMemo(() => reports.filter((report) =>
    (type === "all" || type === "reports") &&
    (!normalized || `${report.title} ${report.format}`.toLocaleLowerCase("ru-RU").includes(normalized)),
  ), [reports, type, normalized]);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-200 bg-white p-4">
        <label className="min-w-56 flex-1 text-xs text-zinc-500">
          Поиск
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Инструмент, отчёт или формат"
            className="mt-1 block w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900"
          />
        </label>
        <label className="text-xs text-zinc-500">
          Тип
          <select
            value={type}
            onChange={(event) => setType(event.target.value as typeof type)}
            className="mt-1 block rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          >
            <option value="all">Всё</option>
            <option value="runs">Запуски</option>
            <option value="reports">Отчёты</option>
          </select>
        </label>
        <label className="text-xs text-zinc-500">
          Статус запуска
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="mt-1 block rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          >
            <option value="all">Любой</option>
            <option value="done">Завершён</option>
            <option value="running">Выполняется</option>
            <option value="queued">В очереди</option>
            <option value="partial">Частично</option>
            <option value="failed">Ошибка</option>
          </select>
        </label>
      </div>

      {(type === "all" || type === "reports") && (
        <section className="mt-5 rounded-lg border border-zinc-200 bg-white p-4">
          <h2 className="text-base font-medium text-zinc-600">Отчёты · {visibleReports.length}</h2>
          {visibleReports.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">Отчётов не найдено.</p>
          ) : (
            <ul className="mt-3 divide-y divide-zinc-100">
              {visibleReports.map((report) => (
                <li key={report.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div>
                    <div className="text-sm font-medium text-zinc-800">{report.title} · {report.format.toUpperCase()}</div>
                    {report.path ? (
                      <Link
                        href={`/api/reports/${report.id}/download` as Route}
                        className="mt-1 inline-block text-xs text-emerald-700 hover:underline"
                      >
                        Скачать {fileName(report.path)}
                      </Link>
                    ) : (
                      <div className="mt-1 text-xs text-zinc-400">файл не записан</div>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400">
                    {day(report.createdAt)}
                    {report.evidenceComplete ? "" : " · данные собраны не полностью"}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(type === "all" || type === "runs") && (
        <section className="mt-5 rounded-lg border border-zinc-200 bg-white p-4">
          <h2 className="text-base font-medium text-zinc-600">Запуски · {visibleRuns.length}</h2>
          {visibleRuns.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">Запусков не найдено.</p>
          ) : (
            <ul className="mt-3 divide-y divide-zinc-100">
              {visibleRuns.map((run) => (
                <li key={run.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div>
                    <Link
                      href={`/runs/${run.id}` as Route}
                      className="text-sm font-medium text-zinc-800 hover:text-emerald-700 hover:underline"
                    >
                      {run.title}
                    </Link>
                    <div className="mt-1 text-xs text-zinc-400">
                      {KIND_LABELS[run.kind] ?? run.kind} · кредиты {run.creditsUsed}
                      {run.degradations.length > 0 ? ` · ${run.degradations.join(", ")}` : ""}
                    </div>
                  </div>
                  <div className="text-right text-xs text-zinc-500">
                    <div>{day(run.createdAt)}</div>
                    <div className="mt-1">{STATUS_LABELS[run.status] ?? run.status}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
