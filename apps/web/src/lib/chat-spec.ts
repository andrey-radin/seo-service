/**
 * Контракт чата по проекту (F-T3-04, UI-04) — **без** серверных зависимостей:
 * модуль импортирует клиентский компонент, поэтому `@seo/db` и `@seo/retrieval`
 * здесь недопустимы (import-graph). Формы повторяют `ChatReport` из
 * `packages/retrieval`, но проверяются только те поля, которые показывает UI.
 */

export interface ChatCitationView {
  ref: string;
  kind: string;
  title: string;
  note: string;
}

export interface ChatReportView {
  status: string;
  projectId: string;
  question: string;
  model: string | null;
  answer: string | null;
  citations: ChatCitationView[];
  droppedCitations: number;
  insufficientData: boolean;
  followUps: string[];
  /** Маркеры prompt-injection в данных проекта (§9.4). */
  injectionSignals?: string[];
  reason: string | null;
  generatedAt: string;
}

export interface ChatRunView {
  runId: string;
  status: string;
  finishedAt: string | null;
  chat: ChatReportView | null;
}

/** Те же границы, что в `chatPayloadSchema` (`packages/retrieval`). */
export const CHAT_LIMITS = {
  minQuestion: 3,
  maxQuestion: 1_000,
  defaultTopK: 12,
} as const;

/** Терминальные статусы запуска: опрос дальше не имеет смысла. */
export const TERMINAL_RUN_STATUSES = new Set(["done", "partial", "failed", "cancelled"]);

export function isTerminal(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}
