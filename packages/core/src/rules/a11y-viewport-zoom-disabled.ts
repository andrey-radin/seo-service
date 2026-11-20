import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 1.4.4: масштабирование запрещено через meta viewport. */
export const a11yViewportZoomDisabled: RuleDefinition = {
  id: "a11y_viewport_zoom_disabled",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    if (!page.extra?.zoomDisabled) return [];
    return [
      finding(
        a11yViewportZoomDisabled,
        page,
        "meta viewport запрещает масштабирование (user-scalable=no / maximum-scale=1) — WCAG 1.4.4",
      ),
    ];
  },
};
