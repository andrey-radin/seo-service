import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * 2.4 «Изображения»: у `<img>` нет `title`.
 *
 * `title` не влияет на индексацию так, как `alt`, поэтому это замечание, а не
 * ошибка: методика «SEO-center» просит его отметить, но не считает критичным.
 */
export const imgTitleMissing: RuleDefinition = {
  id: "img_title_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 2,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const images = page.extra?.images ?? [];
    if (images.length === 0) return [];
    const missing = images.filter((image) => !image.title || image.title.trim() === "").length;
    if (missing === 0) return [];
    return [
      finding(imgTitleMissing, page, `Изображений без title: ${missing}`, {
        missing,
        total: images.length,
      }),
    ];
  },
};
