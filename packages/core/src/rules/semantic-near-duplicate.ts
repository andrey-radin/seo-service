import type { RuleDefinition } from "./types";

/**
 * Семантика: страницы кластера слишком похожи по смыслу (каннибализация
 * по содержанию, а не по ключам).
 *
 * Межстраничная проверка — выполняется обработчиком `semantic_similarity`
 * (apps/worker) поверх pgvector-близости. Per-page `evaluate` намеренно
 * пуст: страница в отдельности «не нарушает» правило.
 */
export const semanticNearDuplicate: RuleDefinition = {
  id: "semantic_near_duplicate",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 3,
  deps: ["helpers/semantic-similarity"],
  params: {},
  evaluate() {
    return [];
  },
};
