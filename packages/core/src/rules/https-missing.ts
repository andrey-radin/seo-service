import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const httpsMissing: RuleDefinition = {
  id: "https_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 7,
  effort: 3,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.finalUrl.startsWith("http://")) {
      return [finding(httpsMissing, page, "Страница доступна по HTTP без HTTPS")];
    }
    return [];
  },
};
