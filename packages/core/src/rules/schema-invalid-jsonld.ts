import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

export const schemaInvalidJson: RuleDefinition = {
  id: "schema_invalid_jsonld",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 3,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (!page.schemaTypes.includes("__invalid_jsonld__")) return [];
    return [finding(schemaInvalidJson, page, "Некорректный JSON-LD")];
  },
};
