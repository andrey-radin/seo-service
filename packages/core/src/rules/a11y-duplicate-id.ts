import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 4.1.1: в документе повторяются `id`. */
export const a11yDuplicateId: RuleDefinition = {
  id: "a11y_duplicate_id",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const duplicates = page.extra?.duplicateIds;
    if (!duplicates || duplicates.length === 0) return [];
    return [
      finding(
        a11yDuplicateId,
        page,
        `Повторяющихся id: ${duplicates.length} (WCAG 4.1.1)`,
        { count: duplicates.length, ids: duplicates.slice(0, 10) },
      ),
    ];
  },
};
