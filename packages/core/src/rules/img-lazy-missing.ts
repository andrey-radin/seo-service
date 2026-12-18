import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * 2.4 «Изображения»: `loading="lazy"` отсутствует.
 *
 * Первое изображение документа не проверяется: это кандидат в LCP, и `lazy`
 * на нём обычно вредит. Всё, что ниже, при отсутствии `lazy` грузится сразу.
 */
export const imgLazyMissing: RuleDefinition = {
  id: "img_lazy_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const images = page.extra?.images ?? [];
    if (images.length <= 1) return [];
    // Первое изображение — кандидат в LCP: lazy на нём не требуем.
    const rest = images.slice(1);
    const missing = rest.filter((image) => image.loading?.toLowerCase() !== "lazy").length;
    if (missing === 0) return [];
    return [
      finding(imgLazyMissing, page, `Изображений без loading="lazy": ${missing}`, {
        missing,
        checked: rest.length,
        total: images.length,
      }),
    ];
  },
};
