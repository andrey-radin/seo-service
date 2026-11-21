import { externalLinks, summarizeByHost } from "../helpers/outlinks";
import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * 2.5 «Исходящие ссылки»: на странице слишком много внешних ссылок.
 *
 * Порог берётся из конфигурации скоринга (`outlinkMaxExternal`), по умолчанию
 * 20. Смысл не в «магии числа», а в том, что десятки внешних ссылок на одной
 * странице обычно означают сквозной блок или ссылочное «облако» — их стоит
 * пересмотреть. Решение всё равно за человеком: severity `warning`, не
 * `critical`.
 */
const DEFAULT_MAX_EXTERNAL = 20;

export const outlinkExternalMany: RuleDefinition = {
  id: "outlink_external_many",
  implVersion: "1.0.0",
  severity: "warning",
  impact: 4,
  effort: 3,
  deps: ["helpers/outlinks"],
  params: { maxExternal: DEFAULT_MAX_EXTERNAL },
  evaluate(page, ctx) {
    const links = externalLinks(page.finalUrl || page.url, page.links);
    const threshold = ctx.thresholds.outlinkMaxExternal ?? DEFAULT_MAX_EXTERNAL;
    if (links.length <= threshold) return [];

    const hosts = summarizeByHost(links);
    return [
      finding(
        outlinkExternalMany,
        page,
        `Внешних ссылок на странице: ${links.length} (порог ${threshold})`,
        {
          external: links.length,
          threshold,
          hosts: hosts.slice(0, 5).map((entry) => ({
            host: entry.host,
            links: entry.links,
            open: entry.open,
          })),
        },
      ),
    ];
  },
};
