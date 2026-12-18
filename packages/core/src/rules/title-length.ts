import { approximatePixelWidth } from "../helpers/page";
import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const titleLength: RuleDefinition = {
  id: "title_length",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 2,
  deps: ["helpers/page"],
  params: { minPixels: 200, maxPixels: 580 },
  evaluate(page, ctx) {
    if (!page.title) return [];
    const width = approximatePixelWidth(page.title);
    const max = ctx.thresholds.titleMaxPx ?? 580;
    const min = ctx.thresholds.titleMinPx ?? 200;
    if (width > max) {
      return [finding(titleLength, page, "Title длиннее рекомендуемого", { width, max })];
    }
    if (width < min) {
      return [finding(titleLength, page, "Title короче рекомендуемого", { width, min })];
    }
    return [];
  },
};
