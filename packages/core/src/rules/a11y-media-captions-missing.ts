import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16 / WCAG 1.2.2: у видео нет субтитров (`<track kind=captions>`). */
export const a11yMediaCaptionsMissing: RuleDefinition = {
  id: "a11y_media_captions_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 6,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const media = page.extra?.media;
    if (!media) return [];
    const silent = media.filter((item) => item.tag === "video" && !item.captions);
    if (silent.length === 0) return [];
    return [
      finding(
        a11yMediaCaptionsMissing,
        page,
        `Видео без субтитров: ${silent.length} (WCAG 1.2.2)`,
        { count: silent.length },
      ),
    ];
  },
};
