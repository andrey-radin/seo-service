import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** WCAG 4.1.2: aria-hidden="true" на iframe — контент скрыт от AT, но может остаться фокусируемым. */
export const a11yIframeAriaHidden: RuleDefinition = {
  id: "a11y_iframe_aria_hidden",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 4,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const hidden = (page.extra?.iframes ?? []).filter((iframe) => iframe.ariaHidden);
    if (hidden.length === 0) return [];
    return [
      finding(
        a11yIframeAriaHidden,
        page,
        `iframe с aria-hidden="true": ${hidden.length} — скрыт от AT, но может быть фокусируемым`,
        { count: hidden.length, samples: hidden.slice(0, 5).map((iframe) => iframe.src) },
      ),
    ];
  },
};
