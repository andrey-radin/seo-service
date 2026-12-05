import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** WCAG 2.2.1: meta refresh — автоматический редирект/перезагрузка без контроля пользователя. */
export const a11yMetaRefresh: RuleDefinition = {
  id: "a11y_meta_refresh",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    if (!page.extra?.metaRefresh) return [];
    return [
      finding(
        a11yMetaRefresh,
        page,
        "meta http-equiv=refresh: автоматический редирект/перезагрузка (WCAG 2.2.1)",
        {},
      ),
    ];
  },
};
