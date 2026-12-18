import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * D (микроразметка v2): обязательные свойства популярных Schema.org-типов.
 * Локальная валидация JSON-LD по документации Google Rich Results — без
 * внешних API (Rich Results Test API закрыт; Яндекс.Вебмастер требует OAuth).
 */
export const schemaMissingProperties: RuleDefinition = {
  id: "schema_missing_properties",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 3,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.schemaIssues.length === 0) return [];
    return [
      finding(
        schemaMissingProperties,
        page,
        `Разметка Schema.org неполная: ${page.schemaIssues.join("; ")}`,
      ),
    ];
  },
};
