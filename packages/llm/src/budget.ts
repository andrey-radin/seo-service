import { LlmError, type LlmUsage } from "./types";

/**
 * Durable, cross-process budget contract implemented by the database repository.
 * settle() and refund() must be idempotent for a reservation because a client can
 * lose the response after the database has committed the transition.
 */
export interface ProviderBudgetStore {
  reserve(input: {
    workspaceId: string;
    provider: string;
    period: "daily" | "monthly";
    amountUsd: number;
    runId?: string | null;
    model: string;
    taskKind?: string;
    promptTokens: number;
    maxOutputTokens: number;
  }): Promise<{ reservationId: string; amountUsd: number; currency: "USD" }>;
  settle(input: {
    workspaceId: string;
    reservationId: string;
    actualAmountUsd: number;
    usage: LlmUsage;
  }): Promise<{ amountUsd: number; currency: "USD" }>;
  refund(input: {
    workspaceId: string;
    reservationId: string;
    reason: string;
  }): Promise<void>;
}

export interface DurableLlmBudgetOptions {
  store: ProviderBudgetStore;
  /** Read from the request/job AsyncLocalStorage scope, never from global state. */
  context: () => {
    workspaceId: string;
    runId?: string | null;
    provider?: string;
    period?: "daily" | "monthly";
    taskKind?: string;
  };
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export interface LlmBudgetReservation {
  reservationId: string;
  amountUsd: number;
  currency: "USD";
}

/**
 * Durable §9.6 guard. Each HTTP attempt reserves under a row lock; reported
 * non-zero usage is settled and attempts without it are refunded. No process-local
 * counters participate in the hard-limit decision.
 */
export class DurableLlmBudget implements LlmBudgetGuard {
  private readonly rates: LlmPriceRates;

  constructor(private readonly options: DurableLlmBudgetOptions) {
    this.rates = {
      inputUsdPer1M: Math.max(0, options.inputUsdPer1M),
      outputUsdPer1M: Math.max(0, options.outputUsdPer1M),
    };
  }

  costFor(promptTokens: number, completionTokens: number): number {
    const cost =
      (promptTokens / 1_000_000) * this.rates.inputUsdPer1M +
      (completionTokens / 1_000_000) * this.rates.outputUsdPer1M;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }

  /** Kept for the common provider interface; reserve() is the atomic check. */
  async assertCanSpend(_estimatedPromptTokens: number, _maxOutputTokens: number): Promise<void> {}

  async reserve(input: {
    model: string;
    promptTokens: number;
    maxOutputTokens: number;
    taskKind?: string;
  }): Promise<LlmBudgetReservation> {
    const context = this.options.context();
    if (!context.workspaceId) throw new LlmError("budget_exceeded", "LLM workspace context is missing");
    try {
      return await this.options.store.reserve({
        ...context,
        provider: context.provider ?? "llm_go",
        period: context.period ?? "monthly",
        amountUsd: this.costFor(input.promptTokens, input.maxOutputTokens),
        model: input.model,
        taskKind: input.taskKind ?? context.taskKind,
        promptTokens: input.promptTokens,
        maxOutputTokens: input.maxOutputTokens,
      });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "provider_budget_exceeded" || code === "provider_budget_exhausted") {
        throw new LlmError("budget_exceeded", error instanceof Error ? error.message : String(error));
      }
      // The store may have committed the reservation before its response was
      // lost. Retrying an unknown outcome can create a second reservation.
      throw new LlmError(
        "provider_unavailable",
        `LLM budget reservation failed: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: false },
      );
    }
  }

  async settle(reservation: LlmBudgetReservation, usage: LlmUsage): Promise<number> {
    const context = this.options.context();
    const result = await this.options.store.settle({
      workspaceId: context.workspaceId,
      reservationId: reservation.reservationId,
      actualAmountUsd: this.costFor(usage.promptTokens, usage.completionTokens),
      usage,
    });
    return result.amountUsd;
  }

  async refund(reservation: LlmBudgetReservation, reason: string): Promise<void> {
    const context = this.options.context();
    await this.options.store.refund({
      workspaceId: context.workspaceId,
      reservationId: reservation.reservationId,
      reason,
    });
  }
}

/**
 * Common provider budget contract. Legacy in-process guards account through
 * recordUsage(); durable guards expose reserve/settle/refund instead. A durable
 * guard must provide all three methods so every HTTP attempt has one terminal
 * accounting transition.
 */
export interface LlmBudgetGuard {
  assertCanSpend(estimatedPromptTokens: number, maxOutputTokens: number): void | Promise<void>;
  recordUsage?(promptTokens: number, completionTokens: number): number | Promise<number>;
  reserve?(input: {
    model: string;
    promptTokens: number;
    maxOutputTokens: number;
    taskKind?: string;
  }): Promise<LlmBudgetReservation>;
  settle?(reservation: LlmBudgetReservation, usage: LlmUsage): Promise<number>;
  refund?(reservation: LlmBudgetReservation, reason: string): Promise<void>;
}

/**
 * Бюджет LLM (§9.6): per-model guard + общий месячный лимит в USD.
 * Оценка токенов до запуска, списание по факту usage. Исчерпанный бюджет —
 * это llm_budget_exceeded (fact-only), а не падение run.
 */

export interface LlmBudgetOptions {
  monthlyLimitUsd: number;
  /** Уже израсходовано в текущем месяце (из provider_usage_ledger). */
  spentUsd?: number;
  /** Тариф провайдера, USD за 1M токенов (0 для free-моделей). */
  inputUsdPer1M?: number;
  outputUsdPer1M?: number;
}

export interface LlmPriceRates {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

/** Грубая оценка токенов до вызова: ~4 символа на токен (§9.6). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class LlmBudget {
  private spent: number;
  private readonly limit: number;
  private readonly rates: LlmPriceRates;

  constructor(options: LlmBudgetOptions) {
    if (!Number.isFinite(options.monthlyLimitUsd) || options.monthlyLimitUsd < 0) {
      throw new Error("monthlyLimitUsd must be a finite non-negative number");
    }
    this.limit = options.monthlyLimitUsd;
    this.spent = Math.max(0, options.spentUsd ?? 0);
    this.rates = {
      inputUsdPer1M: Math.max(0, options.inputUsdPer1M ?? 0),
      outputUsdPer1M: Math.max(0, options.outputUsdPer1M ?? 0),
    };
  }

  get spentUsd(): number {
    return this.spent;
  }

  get remainingUsd(): number {
    return Math.max(0, this.limit - this.spent);
  }

  costFor(promptTokens: number, completionTokens: number): number {
    const cost =
      (promptTokens / 1_000_000) * this.rates.inputUsdPer1M +
      (completionTokens / 1_000_000) * this.rates.outputUsdPer1M;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }

  /** Проверка ДО запроса: оценка стоимости не должна превышать остаток. */
  assertCanSpend(estimatedPromptTokens: number, maxOutputTokens: number): void {
    const estimate = this.costFor(estimatedPromptTokens, maxOutputTokens);
    if (estimate > this.remainingUsd) {
      throw new LlmError(
        "budget_exceeded",
        `LLM budget exhausted: estimated $${estimate.toFixed(6)} > remaining $${this.remainingUsd.toFixed(6)}`,
      );
    }
  }

  /** Списание по факту usage. Возвращает фактическую стоимость. */
  recordUsage(promptTokens: number, completionTokens: number): number {
    const cost = this.costFor(promptTokens, completionTokens);
    this.spent = Math.round((this.spent + cost) * 1_000_000) / 1_000_000;
    return cost;
  }
}
