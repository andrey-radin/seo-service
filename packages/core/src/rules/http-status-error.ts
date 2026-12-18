import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const httpStatusError: RuleDefinition = {
  id: "http_status_error",
  implVersion: "1.0.0",
  severity: "critical",
  impact: 10,
  effort: 3,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.status >= 400) {
      return [finding(httpStatusError, page, `Код ответа ${page.status}`, { status: page.status })];
    }
    return [];
  },
};
