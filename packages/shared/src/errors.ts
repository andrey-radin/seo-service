/**
 * Error taxonomy (ТЗ §5.2, §14).
 * `error_classes` — закрытое множество (запрет §28.31), таблица append-only в БД.
 * Этот файл — единственный источник правды для кода и для seed-миграции.
 */

export const ERROR_CLASS_CODES = [
  "validation",
  "acceptance_required",
  "credits_exhausted",
  "provider_budget_exhausted",
  "llm_budget_exceeded",
  "no_rights",
  "token_expired",
  "source_unavailable",
  "provider_error",
  "rate_limited",
  "network_error",
  "timeout",
  "captcha_timeout",
  "session_login_required",
  "session_missing",
  "engine_unavailable",
  "parse_error",
  "cancelled",
  "dependency_failed",
  "chunk_insert_failed",
  "unknown",
] as const;

export type ErrorClassCode = (typeof ERROR_CLASS_CODES)[number];

export type Severity = "info" | "warning" | "critical";

export interface ErrorClassDefinition {
  code: ErrorClassCode;
  retryable: boolean;
  severity: Severity;
  userMessageRu: string;
}

/** Seed §5.2 + M13 (session_missing, chunk_insert_failed). Append-only. */
export const ERROR_CLASSES: readonly ErrorClassDefinition[] = [
  { code: "validation", retryable: false, severity: "critical", userMessageRu: "Ошибка валидации входных данных" },
  { code: "acceptance_required", retryable: false, severity: "critical", userMessageRu: "Требуется принятие рисков в настройках" },
  { code: "credits_exhausted", retryable: false, severity: "warning", userMessageRu: "Недостаточно кредитов для выполнения задачи" },
  { code: "provider_budget_exhausted", retryable: false, severity: "warning", userMessageRu: "Исчерпан бюджет провайдера" },
  { code: "llm_budget_exceeded", retryable: false, severity: "warning", userMessageRu: "Превышен бюджет LLM" },
  { code: "no_rights", retryable: false, severity: "critical", userMessageRu: "Нет прав доступа к ресурсу" },
  { code: "token_expired", retryable: false, severity: "critical", userMessageRu: "Токен авторизации истёк" },
  { code: "source_unavailable", retryable: true, severity: "warning", userMessageRu: "Источник данных временно недоступен" },
  { code: "provider_error", retryable: true, severity: "warning", userMessageRu: "Ошибка провайдера" },
  { code: "rate_limited", retryable: true, severity: "warning", userMessageRu: "Превышен лимит запросов" },
  { code: "network_error", retryable: true, severity: "warning", userMessageRu: "Ошибка сети" },
  { code: "timeout", retryable: true, severity: "warning", userMessageRu: "Превышено время ожидания" },
  { code: "captcha_timeout", retryable: false, severity: "critical", userMessageRu: "Таймаут решения капчи" },
  { code: "session_login_required", retryable: false, severity: "critical", userMessageRu: "Требуется авторизация в сессии" },
  { code: "session_missing", retryable: false, severity: "critical", userMessageRu: "Сессия не настроена. Создайте её в настройках" },
  { code: "engine_unavailable", retryable: true, severity: "warning", userMessageRu: "Движок временно недоступен" },
  { code: "parse_error", retryable: false, severity: "critical", userMessageRu: "Ошибка парсинга ответа" },
  { code: "cancelled", retryable: false, severity: "info", userMessageRu: "Задача отменена пользователем" },
  { code: "dependency_failed", retryable: false, severity: "critical", userMessageRu: "Зависимая задача завершилась с ошибкой" },
  { code: "chunk_insert_failed", retryable: false, severity: "critical", userMessageRu: "Ошибка вставки пачки задач" },
  { code: "unknown", retryable: false, severity: "critical", userMessageRu: "Неизвестная ошибка" },
] as const;

const ERROR_CLASS_BY_CODE = new Map<string, ErrorClassDefinition>(
  ERROR_CLASSES.map((entry) => [entry.code, entry]),
);

export function errorClassDefinition(code: ErrorClassCode): ErrorClassDefinition {
  const found = ERROR_CLASS_BY_CODE.get(code);
  if (!found) {
    throw new Error(`Unknown error class: ${code}`);
  }
  return found;
}

export function userMessageFor(code: ErrorClassCode): string {
  return errorClassDefinition(code).userMessageRu;
}

export function isRetryable(code: ErrorClassCode): boolean {
  return errorClassDefinition(code).retryable;
}

/**
 * Прикладная ошибка джобы. `detail` никогда не попадает в отчёт/UI:
 * он пишется только в jobs.last_error_detail (админ-лог/DLQ-inspect).
 */
export class JobError extends Error {
  readonly code: ErrorClassCode;
  readonly detail: string | undefined;

  constructor(code: ErrorClassCode, detail?: string, options?: { cause?: unknown }) {
    super(userMessageFor(code), options);
    this.name = "JobError";
    this.code = code;
    this.detail = detail;
  }
}

/** Redacted-сообщение для UI/отчёта: только канонический текст класса. */
export function redactedMessage(error: unknown): string {
  if (error instanceof JobError) {
    return userMessageFor(error.code);
  }
  if (error instanceof Error) {
    return error.message.slice(0, 500);
  }
  return "Неизвестная ошибка";
}
