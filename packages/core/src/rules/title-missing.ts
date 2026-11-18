import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const titleMissing: RuleDefinition = {
  id: "title_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 9,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.title && page.title.trim().length > 0) return [];
    return [finding(titleMissing, page, "Отсутствует тег title")];
  },
};
