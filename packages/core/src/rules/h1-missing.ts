import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const h1Missing: RuleDefinition = {
  id: "h1_missing",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 8,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.h1.length > 0) return [];
    return [finding(h1Missing, page, "Отсутствует H1")];
  },
};
