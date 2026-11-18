import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const noindexPresent: RuleDefinition = {
  id: "noindex_present",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 9,
  effort: 1,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    const robots = (page.metaRobots ?? "").toLowerCase();
    if (robots.includes("noindex")) {
      return [finding(noindexPresent, page, "Страница закрыта от индексации (noindex)")];
    }
    return [];
  },
};
