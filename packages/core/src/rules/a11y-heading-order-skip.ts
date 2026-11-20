import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 1.3.1: уровни заголовков прыгают через ступень (h2 → h4). */
export const a11yHeadingOrderSkip: RuleDefinition = {
  id: "a11y_heading_order_skip",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 3,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const levels = page.extra?.headingLevels;
    if (!levels || levels.length < 2) return [];
    const skips: Array<{ from: number; to: number }> = [];
    for (let index = 1; index < levels.length; index += 1) {
      const prev = levels[index - 1]!;
      const next = levels[index]!;
      if (next > prev + 1) skips.push({ from: prev, to: next });
    }
    if (skips.length === 0) return [];
    return [
      finding(
        a11yHeadingOrderSkip,
        page,
        `Пропуск уровня заголовков: ${skips.length} (WCAG 1.3.1)`,
        { count: skips.length, samples: skips.slice(0, 5) },
      ),
    ];
  },
};
