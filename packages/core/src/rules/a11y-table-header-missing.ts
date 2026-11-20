import { finding } from "../helpers/rule-finding";
import type { RuleDefinition } from "./types";

/**
 * F-T2-16 / WCAG 1.3.1: таблица без `<th>` и `<caption>`.
 * Статически нельзя отличить таблицу данных от вёрсточной, поэтому severity
 * `info` и формулировка «похоже на таблицу данных».
 */
export const a11yTableHeaderMissing: RuleDefinition = {
  id: "a11y_table_header_missing",
  implVersion: "1.0.0",
  severity: "info",
  impact: 3,
  effort: 3,
  deps: ["helpers/extra-audit"],
  params: {},
  evaluate(page) {
    const tables = page.extra?.tables;
    if (!tables) return [];
    const suspicious = tables.filter((table) => table.headers === 0 && !table.hasCaption);
    if (suspicious.length === 0) return [];
    return [
      finding(
        a11yTableHeaderMissing,
        page,
        `Таблиц без th/caption: ${suspicious.length} — если это таблица данных, нужны заголовки (WCAG 1.3.1)`,
        { count: suspicious.length },
      ),
    ];
  },
};
