import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 2.4.3: положительный tabindex ломает естественный порядок. */
export const a11yPositiveTabindex: RuleDefinition = {
  id: "a11y_positive_tabindex",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 4,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const count = page.extra?.positiveTabindex ?? 0;
    if (count === 0) return [];
    return [
      finding(
        a11yPositiveTabindex,
        page,
        `Элементов с tabindex > 0: ${count} (WCAG 2.4.3)`,
        { count },
      ),
    ];
  },
};
