import type { Env } from "@seo/shared";
import { LlmBudget, type LlmBudgetGuard } from "./budget";
import { createOpenAiCompatibleProvider, type OpenAiCompatibleConfig } from "./openai-compatible";
import type { LlmProvider } from "./types";

/**
 * Сборка провайдера из валидированного окружения (§9.5).
 * LLM_BASE_URL включає адаптер A; без него остаётся OpenCode Go (адаптер B).
 * Секреты не логируются и не попадают в ответы.
 */

export interface LlmEnvLike {
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
  LLM_API_KEY?: string;
  LLM_TIMEOUT_MS: number;
  LLM_PRICE_INPUT_PER_1M: number;
  LLM_PRICE_OUTPUT_PER_1M: number;
  LLM_SUPPORTS_JSON_SCHEMA: boolean;
  LLM_SESSION_ID?: string;
  LLM_MONTHLY_BUDGET_USD: number;
  OPENCODE_GO_BASE_URL: string;
  OPENCODE_GO_MODEL: string;
}

export interface ProviderFactoryOptions {
  /** Уже израсходовано в месяце (provider_usage_ledger). */
  spentUsd?: number;
  fetchImpl?: OpenAiCompatibleConfig["fetchImpl"];
  budget?: LlmBudgetGuard;
}

export function createLlmProvider(env: LlmEnvLike, options: ProviderFactoryOptions = {}): LlmProvider {
  const baseUrl = env.LLM_BASE_URL ?? env.OPENCODE_GO_BASE_URL;
  const model = env.LLM_MODEL ?? env.OPENCODE_GO_MODEL;
  const budget =
    options.budget ??
    new LlmBudget({
      monthlyLimitUsd: env.LLM_MONTHLY_BUDGET_USD,
      spentUsd: options.spentUsd,
      inputUsdPer1M: env.LLM_PRICE_INPUT_PER_1M,
      outputUsdPer1M: env.LLM_PRICE_OUTPUT_PER_1M,
    });
  return createOpenAiCompatibleProvider({
    baseUrl,
    model,
    apiKey: env.LLM_API_KEY,
    timeoutMs: env.LLM_TIMEOUT_MS,
    supportsJsonSchema: env.LLM_SUPPORTS_JSON_SCHEMA,
    sessionId: env.LLM_SESSION_ID,
    fetchImpl: options.fetchImpl,
    budget,
  });
}

export type { Env };
