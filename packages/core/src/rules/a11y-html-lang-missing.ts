import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 3.1.1: у документа не указан язык. */
export const a11yHtmlLangMissing: RuleDefinition = {
  id: "a11y_html_lang_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 1,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.lang !== null && page.lang.trim().length > 0) return [];
    return [finding(a11yHtmlLangMissing, page, "У <html> нет атрибута lang (WCAG 3.1.1)")];
  },
};
