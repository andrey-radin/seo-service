import { externalLinks, summarizeByHost } from "../helpers/outlinks";
import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * 2.5 «Исходящие ссылки»: внешние ссылки без закрывающего `rel`.
 *
 * Правило показывает факт: сколько внешних ссылок остаётся открытыми для
 * индексации и на каких доменах. Оно **не** решает за владельца, какие из них
 * полезны: свои ресурсы компании и тематические партнёры закрывать не нужно.
 * Поэтому severity `info`, а в данных — домены и примеры анкоров.
 *
 * Счётчики/аналитика исключены из проверки (см. `helpers/outlinks`).
 */
export const outlinkNofollowMissing: RuleDefinition = {
  id: "outlink_nofollow_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 2,
  deps: ["helpers/outlinks"],
  params: {},
  evaluate(page) {
    const links = externalLinks(page.finalUrl || page.url, page.links);
    const open = links.filter((link) => !link.closed);
    if (open.length === 0) return [];

    const hosts = summarizeByHost(open);
    return [
      finding(
        outlinkNofollowMissing,
        page,
        `Внешних ссылок без nofollow: ${open.length} (доменов: ${hosts.length})`,
        {
          external: links.length,
          open: open.length,
          hosts: hosts.slice(0, 5).map((entry) => ({
            host: entry.host,
            links: entry.links,
            anchors: entry.sampleAnchors,
          })),
        },
      ),
    ];
  },
};
