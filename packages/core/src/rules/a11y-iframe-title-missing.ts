import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 4.1.2: у iframe нет title. */
export const a11yIframeTitleMissing: RuleDefinition = {
  id: "a11y_iframe_title_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const extra = page.extra;
    if (!extra) return [];
    const untitled = extra.iframes.filter(
      (iframe) => !iframe.ariaHidden && (iframe.title === null || iframe.title.trim().length === 0),
    );
    if (untitled.length === 0) return [];
    return [
      finding(
        a11yIframeTitleMissing,
        page,
        `iframe без title: ${untitled.length} (WCAG 4.1.2)`,
        { count: untitled.length, samples: untitled.slice(0, 5).map((iframe) => iframe.src) },
      ),
    ];
  },
};
