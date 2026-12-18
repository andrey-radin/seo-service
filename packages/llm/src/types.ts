/**
 * Контракты LLM-слоя (§9). Провайдер model-agnostic: модель — строка запроса,
 * каталог синхронизируется из /models, политика бюджета — отдельный guard.
 */
import type { ZodType } from "zod";

export type LlmMessageRole = "system" | "user" | "assistant";

export interface LlmMessage {
  role: LlmMessageRole;
  content: string;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LlmCompletionOptions {
  /** Переопределение модели по умолчанию (каталог в llm_models). */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** Стабильный идентификатор сессии для x-opencode-session (§9.5). */
  sessionId?: string;
}

export interface LlmCompletion {
  text: string;
  model: string;
  usage: LlmUsage;
  /** Оценка стоимости в USD по тарифу провайдера (0 для free-моделей). */
  costUsd: number;
  finishReason: string | null;
}

export interface LlmModelInfo {
  id: string;
  ownedBy: string | null;
  created: number | null;
}

export interface StructuredInput<T> {
  /** Тип задачи; определяет scope кэша (см. @seo/shared/contracts/llm-cache). */
  taskKind: string;
  messages: readonly LlmMessage[];
  schema: ZodType<T>;
  /** Имя json_schema для провайдеров, поддерживающих structured output. */
  schemaName?: string;
  options?: LlmCompletionOptions;
  /** Количество повторов при невалидном JSON/схеме (по умолчанию 2). */
  maxRetries?: number;
}

export interface StructuredCompletion<T> {
  value: T;
  completion: LlmCompletion;
  /** Количество дополнительных попыток (0 — с первой). */
  retries: number;
}

export interface LlmProvider {
  readonly name: string;
  listModels(): Promise<LlmModelInfo[]>;
  complete(messages: readonly LlmMessage[], options?: LlmCompletionOptions): Promise<LlmCompletion>;
  completeStructured<T>(input: StructuredInput<T>): Promise<StructuredCompletion<T>>;
}

/**
 * Коды ошибок совпадают с ErrorClass (§14): ошибка LLM не роняет run,
 * а деградирует до fact-only с пометкой (§9.6).
 */
export type LlmErrorCode =
  | "provider_unavailable"
  | "rate_limited"
  | "timeout"
  | "budget_exceeded"
  | "invalid_output"
  | "bad_request"
  | "unauthorized";

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(code: LlmErrorCode, message: string, options: { status?: number | null; retryable?: boolean } = {}) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? (code === "rate_limited" || code === "timeout" || code === "provider_unavailable");
  }
}
