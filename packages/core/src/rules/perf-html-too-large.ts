import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/** F-T2-16: HTML страницы больше 2 МиБ — тяжёлый парсинг и медленный рендер. */
export const perfHtmlTooLarge: RuleDefinition = {
  id: "perf_html_too_large",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 5,
  effort: 6,
  deps: ["helpers/page"],
  params: { maxBytes: 2097152 },
  evaluate(page, ctx) {
    const limit = ctx.thresholds.htmlMaxBytes ?? perfHtmlTooLarge.params.maxBytes ?? 2_097_152;
    if (page.htmlBytes <= limit) return [];
    return [
      finding(perfHtmlTooLarge, page, `HTML ${page.htmlBytes} байт больше ${limit}`, {
        htmlBytes: page.htmlBytes,
        limitBytes: limit,
      }),
    ];
  },
};
