import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 2.4.1: нет ссылки-пропуска навигации. */
export const a11ySkipLinkMissing: RuleDefinition = {
  id: "a11y_skip_link_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 2,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra || extra.hasSkipLink) return [];
    return [
      finding(
        a11ySkipLinkMissing,
        page,
        "Нет ссылки-пропуска к основному содержимому (WCAG 2.4.1)",
      ),
    ];
  },
};
