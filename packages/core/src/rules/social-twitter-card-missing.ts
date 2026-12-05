import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** Social: есть Open Graph, но нет twitter:card — Twitter/X возьмёт og, но card-тип не задан. */
export const socialTwitterCardMissing: RuleDefinition = {
  id: "social_twitter_card_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 2,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const social = page.extra?.social;
    if (!social) return [];
    const hasOg = Boolean(social.ogTitle || social.ogDescription || social.ogImage);
    if (!hasOg || (social.twitterCard && social.twitterCard.trim().length > 0)) return [];
    return [
      finding(
        socialTwitterCardMissing,
        page,
        "Open Graph задан, но twitter:card отсутствует",
        {},
      ),
    ];
  },
};
