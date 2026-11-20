import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * F-T2-16 / WCAG 1.1.1: у изображения нет атрибута `alt`.
 * `alt=""` — валидная декоративная картинка, поэтому проверяется именно
 * отсутствие атрибута, а не пустая строка.
 */
export const a11yImgAltMissing: RuleDefinition = {
  id: "a11y_img_alt_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 8,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    const missing = page.images.filter((image) => image.alt === null);
    if (missing.length === 0) return [];
    return [
      finding(
        a11yImgAltMissing,
        page,
        `Изображений без атрибута alt: ${missing.length} (WCAG 1.1.1)`,
        { count: missing.length, samples: missing.slice(0, 5).map((image) => image.src) },
      ),
    ];
  },
};
