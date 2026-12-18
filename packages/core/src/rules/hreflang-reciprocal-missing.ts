import type { RuleDefinition } from "./types";

/**
 * Hreflang: целевая страница не ссылается hreflang обратно на текущую.
 *
 * Проверка межстраничная — выполняется в post-pass обработчика extra_audit
 * (apps/worker), где доступны hreflang всех страниц прогона. Per-page
 * `evaluate` намеренно пуст: находки конструируются обработчиком через
 * RuleFinding напрямую, чтобы не тянуть весь PageFacts в реестр.
 */
export const hreflangReciprocalMissing: RuleDefinition = {
  id: "hreflang_reciprocal_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate() {
    return [];
  },
};
