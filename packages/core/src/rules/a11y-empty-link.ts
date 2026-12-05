import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** WCAG 2.1.1/4.1.2: ссылки без рабочего href — кнопки-ссылки, javascript:, «#». */
export const a11yEmptyLink: RuleDefinition = {
  id: "a11y_empty_link",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 4,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const count = page.extra?.emptyLinks ?? 0;
    if (count === 0) return [];
    return [
      finding(
        a11yEmptyLink,
        page,
        `ссылок без рабочего href: ${count} (href="#", пустой или javascript:)`,
        { count },
      ),
    ];
  },
};
