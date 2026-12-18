import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * F-T2-16: есть hreflang-разметка, но нет self-referencing записи.
 * Сравниваем и по href (с точностью до трейлинг-слэша), и по языку страницы.
 */
export const hreflangSelfMissing: RuleDefinition = {
  id: "hreflang_self_missing",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 2,
  deps: ["helpers/page"],
  params: {},
  evaluate(page) {
    if (page.hreflang.length === 0) return [];
    const normalize = (value: string): string => value.trim().replace(/\/+$/, "").toLowerCase();
    const selfUrl = normalize(page.finalUrl || page.url);
    const pageLang = page.lang?.trim().toLowerCase() ?? null;
    const hasSelf = page.hreflang.some((entry) => {
      const lang = entry.lang.trim().toLowerCase();
      if (lang === "x-default") return false;
      const href = normalize(entry.href);
      if (href.length > 0 && (href === selfUrl || selfUrl.endsWith(href.replace(/^https?:\/\/[^/]+/i, "")))) {
        return true;
      }
      return pageLang !== null && lang === pageLang && href.length === 0;
    });
    if (hasSelf) return [];
    return [
      finding(
        hreflangSelfMissing,
        page,
        "В hreflang нет self-referencing записи для этой страницы",
        { langs: page.hreflang.map((entry) => entry.lang), pageLang },
      ),
    ];
  },
};
