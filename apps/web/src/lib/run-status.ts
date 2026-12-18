/** Лейблы статусов прогонов — без тяжёлых импортов, безопасно для client-компонентов. */
export const HISTORY_STATUSES = ["queued", "running", "paused", "done", "partial", "failed", "cancelled"] as const;

export const RUN_STATUS_LABELS: Record<string, string> = {
  completed: "завершён",
  ok: "завершён",
  success: "завершён",
  running: "выполняется",
  paused: "приостановлен",
  queued: "в очереди",
  done: "завершён",
  pending: "ожидает",
  partial: "частично",
  failed: "ошибка",
  error: "ошибка",
  dead: "ошибка",
  cancelled: "отменён",
};
