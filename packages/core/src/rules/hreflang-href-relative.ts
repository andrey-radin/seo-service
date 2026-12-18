import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16: href в hreflang относительный — поисковик его не применит. */
export const hreflangHrefRelative: RuleDefinition = {
  id: "hreflang_href_relative",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 1,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    const relative = page.hreflang.filter((entry) => !/^(https?:)?\/\//i.test(entry.href.trim()));
    if (relative.length === 0) return [];
    return [
      finding(
        hreflangHrefRelative,
        page,
        `Относительных href в hreflang: ${relative.length}`,
        { count: relative.length, values: relative.slice(0, 10).map((entry) => entry.href) },
      ),
    ];
  },
};
