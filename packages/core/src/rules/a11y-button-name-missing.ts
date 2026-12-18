import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 4.1.2: у кнопки нет доступного имени. */
export const a11yButtonNameMissing: RuleDefinition = {
  id: "a11y_button_name_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 7,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra) return [];
    const unnamed = extra.buttons.filter(
      (button) => button.text.length === 0 && (button.ariaName === null || button.ariaName.trim().length === 0),
    );
    if (unnamed.length === 0) return [];
    return [
      finding(
        a11yButtonNameMissing,
        page,
        `Кнопок без текста и без aria-label: ${unnamed.length} (WCAG 4.1.2)`,
        { count: unnamed.length },
      ),
    ];
  },
};
