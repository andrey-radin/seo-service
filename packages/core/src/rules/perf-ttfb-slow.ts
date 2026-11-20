import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * F-T2-16: медленный ответ сервера (TTFB).
 * Порог берётся из `scoring_config.thresholds.ttfbWarnMs`, а не из константы,
 * чтобы аудит и техпроверки не расходились.
 */
export const perfTtfbSlow: RuleDefinition = {
  id: "perf_ttfb_slow",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 4,
  deps: ["helpers/page"],
  params: {},
  evaluate(page, ctx) {
    const threshold = ctx.thresholds.ttfbWarnMs ?? 1_500;
    const ttfb = page.ttfbMs;
    if (ttfb === null || ttfb <= threshold) return [];
    return [
      finding(perfTtfbSlow, page, `TTFB ${ttfb} мс больше порога ${threshold} мс`, {
        ttfbMs: ttfb,
        thresholdMs: threshold,
      }),
    ];
  },
};
