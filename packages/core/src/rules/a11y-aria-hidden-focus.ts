import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** WCAG 4.1.2: aria-hidden="true" на фокусируемом элементе или контейнере с фокусируемым внутри. */
export const a11yAriaHiddenFocus: RuleDefinition = {
  id: "a11y_aria_hidden_focus",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const count = page.extra?.ariaHiddenFocusable ?? 0;
    if (count === 0) return [];
    return [
      finding(
        a11yAriaHiddenFocus,
        page,
        `aria-hidden="true" на фокусируемом контенте: ${count} — скрыто от AT, но доступно с клавиатуры`,
        { count },
      ),
    ];
  },
};
