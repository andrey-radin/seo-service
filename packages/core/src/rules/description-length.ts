import { approximatePixelWidth } from "../helpers/page";
import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const descriptionLength: RuleDefinition = {
  id: "description_length",
  implVersion: "1.0.0",
  severity: "info",
  impact: 4,
  effort: 2,
  deps: ["helpers/page"],
  params: { minPixels: 400, maxPixels: 990 },
  evaluate(page, ctx) {
    if (!page.description) return [];
    const width = approximatePixelWidth(page.description);
    const max = ctx.thresholds.descriptionMaxPx ?? 990;
    const min = ctx.thresholds.descriptionMinPx ?? 400;
    if (width > max || width < min) {
      return [
        finding(descriptionLength, page, "Длина description вне рекомендуемого диапазона", {
          width,
          min,
          max,
        }),
      ];
    }
    return [];
  },
};
