import { LlmError } from "./types";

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
