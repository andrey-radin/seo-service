import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16: код языка в hreflang не похож на BCP 47. */
export const hreflangLangInvalid: RuleDefinition = {
  id: "hreflang_lang_invalid",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 1,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    const pattern = /^(x-default|[a-z]{2,3}(-[a-z0-9]{2,8})*)$/i;
    const invalid = page.hreflang.filter((entry) => !pattern.test(entry.lang.trim()));
    if (invalid.length === 0) return [];
    return [
      finding(
        hreflangLangInvalid,
        page,
        `Некорректных кодов языка в hreflang: ${invalid.length}`,
        { count: invalid.length, values: invalid.slice(0, 10).map((entry) => entry.lang) },
      ),
    ];
  },
};
