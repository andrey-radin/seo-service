import type { ErrorClassCode } from "./errors";

/**
 * Таблица error_class → spend_policy (ТЗ §14).
 * spend = cost_per_unit × completeness; refund = reserved_unit − spend.
 */

export type SpendPolicy = "refund" | "partial" | "spend" | "browser_time" | "conservative";

export const SPEND_POLICY: Readonly<Record<ErrorClassCode, SpendPolicy>> = {
  validation: "refund",
  acceptance_required: "refund",
  credits_exhausted: "refund",
  provider_budget_exhausted: "refund",
  llm_budget_exceeded: "refund",
  no_rights: "refund",
  token_expired: "refund",
  source_unavailable: "partial",
  provider_error: "partial",
  rate_limited: "refund",
  network_error: "partial",
  timeout: "partial",
  captcha_timeout: "browser_time",
  session_login_required: "refund",
  session_missing: "refund",
  engine_unavailable: "refund",
  parse_error: "spend",
  cancelled: "refund",
  dependency_failed: "refund",
  chunk_insert_failed: "refund",
  unknown: "conservative",
};

/** Дефолт completeness, если джоба не задала явно (ТЗ §14). */
export const DEFAULT_COMPLETENESS: Readonly<Record<ErrorClassCode, number>> = {
  validation: 0,
  acceptance_required: 0,
  credits_exhausted: 0,
  provider_budget_exhausted: 0,
  llm_budget_exceeded: 0,
  no_rights: 0,
  token_expired: 0,
  source_unavailable: 0.5,
  provider_error: 0.5,
  rate_limited: 0,
  network_error: 0.5,
  timeout: 0.5,
  captcha_timeout: 0, // вычисляется как min(1, browser_seconds / captcha_timeout_seconds)
  session_login_required: 0,
  session_missing: 0,
  engine_unavailable: 0,
  parse_error: 1,
  cancelled: 0,
  dependency_failed: 0,
  chunk_insert_failed: 0,
  unknown: 0.5, // partial 0.0: консервативно, списание 0
};

export interface SpendInput {
  errorClass?: ErrorClassCode | null;
  costPerUnit: number;
  /** Явно заданная джобой полнота [0..1]; при отсутствии берётся дефолт класса. */
  completeness?: number | null;
  browserSeconds?: number | null;
  captchaTimeoutSeconds?: number | null;
}

export interface SpendResult {
  completeness: number;
  spend: number;
  refund: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function computeSpend(input: SpendInput): SpendResult {
  const { costPerUnit, errorClass } = input;
  if (!Number.isFinite(costPerUnit) || costPerUnit < 0) {
    throw new Error("costPerUnit must be a finite non-negative number");
  }

  let completeness: number;
  if (input.completeness !== undefined && input.completeness !== null) {
    completeness = clamp01(input.completeness);
  } else if (errorClass === "captcha_timeout") {
    const timeout = input.captchaTimeoutSeconds ?? 0;
    completeness = timeout > 0 ? clamp01((input.browserSeconds ?? 0) / timeout) : 0;
  } else if (errorClass) {
    completeness = DEFAULT_COMPLETENESS[errorClass];
    if (errorClass === "unknown") {
      // «partial 0.0» в таблице §14: консервативно не списываем больше нуля.
      completeness = 0;
    }
  } else {
    // Успешный терминал без ошибки: работа выполнена полностью.
    completeness = 1;
  }

  const spend = round4(costPerUnit * completeness);
  const refund = round4(Math.max(0, costPerUnit - spend));
  return { completeness, spend, refund };
}
