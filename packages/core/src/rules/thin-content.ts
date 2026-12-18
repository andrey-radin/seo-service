import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const thinContent: RuleDefinition = {
  id: "thin_content",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 6,
  deps: ["helpers/page"],
  params: { minChars: 500 },
  evaluate(page) {
    if (page.text.length >= 500) return [];
    return [finding(thinContent, page, "Мало текста на странице", { chars: page.text.length })];
  },
};
