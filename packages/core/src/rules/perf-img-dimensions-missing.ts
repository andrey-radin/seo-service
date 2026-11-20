import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16: у изображений нет width/height — риск сдвига вёрстки (CLS). */
export const perfImgDimensionsMissing: RuleDefinition = {
  id: "perf_img_dimensions_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 4,
  effort: 3,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const count = page.extra?.imagesWithoutDimensions ?? 0;
    if (count === 0) return [];
    return [
      finding(perfImgDimensionsMissing, page, `Изображений без width/height: ${count}`, { count }),
    ];
  },
};
