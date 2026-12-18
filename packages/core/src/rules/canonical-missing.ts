import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const canonicalMissing: RuleDefinition = {
  id: "canonical_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 6,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.canonical) return [];
    return [finding(canonicalMissing, page, "Отсутствует canonical")];
  },
};
