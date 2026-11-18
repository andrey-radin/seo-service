import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const imgAltMissing: RuleDefinition = {
  id: "img_alt_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    const missing = page.images.filter((image) => !image.alt || image.alt.trim() === "").length;
    if (missing === 0) return [];
    return [finding(imgAltMissing, page, "Изображения без alt", { missing, total: page.images.length })];
  },
};
