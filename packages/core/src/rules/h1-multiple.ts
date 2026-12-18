import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const h1Multiple: RuleDefinition = {
  id: "h1_multiple",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.h1.length <= 1) return [];
    return [finding(h1Multiple, page, "Несколько H1 на странице", { count: page.h1.length })];
  },
};
