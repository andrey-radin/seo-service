import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const noindexPresent: RuleDefinition = {
  id: "noindex_present",
  implVersion: "1.0.1",
  severity: "critical",
  impact: 9,
  effort: 1,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (/(?:^|[,\s])noindex(?:$|[,\s])/i.test(page.metaRobots ?? "")) {
      return [finding(noindexPresent, page, "Страница закрыта от индексации (noindex)")];
    }
    return [];
  },
};
