import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const descriptionMissing: RuleDefinition = {
  id: "description_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 7,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.description && page.description.trim().length > 0) return [];
    return [finding(descriptionMissing, page, "Отсутствует meta description")];
  },
};
