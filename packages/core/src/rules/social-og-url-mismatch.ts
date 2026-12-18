import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** Social: og:url расходится с финальным URL страницы — канонический адрес для шаринга другой. */
export const socialOgUrlMismatch: RuleDefinition = {
  id: "social_og_url_mismatch",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 1,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const ogUrl = page.extra?.social.ogUrl;
    if (!ogUrl || ogUrl.trim().length === 0) return [];
    const normalize = (value: string) => value.trim().replace(/\/+$/, "").toLowerCase();
    const candidates = [page.finalUrl, page.url, page.extra ? "" : ""].filter(Boolean);
    if (candidates.some((candidate) => normalize(candidate) === normalize(ogUrl))) return [];
    return [
      finding(
        socialOgUrlMismatch,
        page,
        `og:url (${ogUrl}) не совпадает с URL страницы (${page.finalUrl})`,
        { ogUrl, finalUrl: page.finalUrl },
      ),
    ];
  },
};
