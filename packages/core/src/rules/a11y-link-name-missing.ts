import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 2.4.4: у ссылки нет доступного имени. */
export const a11yLinkNameMissing: RuleDefinition = {
  id: "a11y_link_name_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 7,
  effort: 2,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra || extra.linksWithoutName === 0) return [];
    return [
      finding(
        a11yLinkNameMissing,
        page,
        `Ссылок без текста и без aria-label: ${extra.linksWithoutName} (WCAG 2.4.4)`,
        { count: extra.linksWithoutName },
      ),
    ];
  },
};
