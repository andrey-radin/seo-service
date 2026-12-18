import { stat } from "node:fs/promises";
import type { listScheduleHistory } from "@seo/db";
import { ERROR_CLASSES } from "@seo/shared";
import { formatMskDate } from "./datetime";

type HistoryRow = Awaited<ReturnType<typeof listScheduleHistory>>[number];

export interface ScheduleExecution {
  id: string;
  scheduledAt: string;
  status: string;
  runId: string | null;
  error: string | null;
  period: string | null;
  report: { id: string; format: string } | null;
}

function failure(row: HistoryRow) {
  if (row.status !== "failed" && row.status !== "partial" && row.status !== "planned") return null;
  const known = ERROR_CLASSES.find((entry) => entry.code === row.errorClass);
  if (known) return known.userMessageRu;
  if (row.error === "Schedule disabled") return "Расписание отключено до запуска.";
  if (row.error === "Schedule changed before enqueue") return "Расписание изменилось до запуска.";
  if (row.error && /недостаточно кредитов/i.test(row.error)) return "Недостаточно кредитов для выполнения проверки.";
  if (!row.runId && row.error) return "Не удалось поставить проверку в очередь.";
  return row.status === "failed" ? "Проверка прервана. Подробности в шагах запуска." : null;
}

export async function scheduleHistoryView(rows: HistoryRow[]) {
  const history: Record<string, ScheduleExecution[]> = {};
  for (const row of rows) {
    const complete = row.status === "done" || row.status === "partial";
    const file = complete && row.path ? await stat(row.path).catch(() => null) : null;
    const period = row.from && row.to && Number.isFinite(Date.parse(row.from)) && Number.isFinite(Date.parse(row.to))
      ? `${formatMskDate(row.from)} – ${formatMskDate(row.to)}` : null;
    (history[row.scheduleId] ??= []).push({
      id: row.id, scheduledAt: row.scheduledAt.toISOString(), status: row.status, runId: row.runId,
      error: failure(row), period,
      report: file?.isFile() && file.size > 0 && row.reportId && row.format
        ? { id: row.reportId, format: row.format.toUpperCase() } : null,
    });
  }
  return history;
}
