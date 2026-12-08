import type { RunProgressRow } from "@seo/db";

export type { RunProgressRow };

/**
 * Сигнатура снимка прогресса запусков для SSE: стабильна к порядку строк,
 * меняется при любом изменении статуса/счётчиков/completeness.
 * Используется и на сервере (route), и в тестах.
 */
export function buildRunEventsSignature(rows: RunProgressRow[]): string {
  const normalized = rows
    .map((row) => ({
      runId: row.runId,
      projectId: row.projectId,
      status: row.status,
      doneJobs: row.doneJobs,
      totalJobs: row.totalJobs,
      runningKinds: [...row.runningKinds].sort(),
      runningCompleteness: row.runningCompleteness,
    }))
    .sort((a, b) => a.runId.localeCompare(b.runId));
  return JSON.stringify(normalized);
}
