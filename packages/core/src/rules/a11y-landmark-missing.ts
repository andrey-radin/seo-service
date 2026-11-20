import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 1.3.1, 2.4.1: нет ориентира `main`. */
export const a11yLandmarkMissing: RuleDefinition = {
  id: "a11y_landmark_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra || extra.hasMain) return [];
    return [
      finding(a11yLandmarkMissing, page, "Нет ориентира <main> или role=\"main\" (WCAG 1.3.1, 2.4.1)"),
    ];
  },
};
