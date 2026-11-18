import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const schemaMissing: RuleDefinition = {
  id: "schema_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 5,
  effort: 4,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.schemaTypes.length > 0) return [];
    return [finding(schemaMissing, page, "Нет разметки Schema.org (JSON-LD)")];
  },
};
