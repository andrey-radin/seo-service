import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 1.3.1, 3.3.2: у поля формы нет программной метки. */
export const a11yFormLabelMissing: RuleDefinition = {
  id: "a11y_form_label_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 7,
  effort: 3,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra) return [];
    const unlabeled = extra.formControls.filter((control) => !control.hidden && !control.labeled);
    if (unlabeled.length === 0) return [];
    return [
      finding(
        a11yFormLabelMissing,
        page,
        `Полей формы без label/aria-label: ${unlabeled.length} (WCAG 1.3.1, 3.3.2)`,
        {
          count: unlabeled.length,
          samples: unlabeled.slice(0, 5).map((control) => `${control.tag}${control.type ? `[type=${control.type}]` : ""}`),
        },
      ),
    ];
  },
};
