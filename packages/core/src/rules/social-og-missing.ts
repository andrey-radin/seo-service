import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** Social: нет базовых Open Graph-полей — превью при шаринге будет пустым. */
export const socialOgMissing: RuleDefinition = {
  id: "social_og_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 4,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const social = page.extra?.social;
    if (!social) return [];
    const missing = (["ogTitle", "ogDescription", "ogImage"] as const).filter(
      (key) => !social[key] || social[key]!.trim().length === 0,
    );
    if (missing.length === 0) return [];
    return [
      finding(
        socialOgMissing,
        page,
        `Open Graph неполный: нет ${missing.join(", ")}`,
        { missing },
      ),
    ];
  },
};
