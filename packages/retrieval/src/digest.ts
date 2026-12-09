import type { RetrievalDoc } from "./types";

/**
 * F-T3-04: сборка фрагментов из данных проекта.
 *
 * Вход — уже прочитанные строки (домен не знает про SQL). Правило одно:
 * фрагмент содержит только то, что реально есть в БД. Нет данных — нет
 * фрагмента, а не «нули»: пустая выдача честно означает «в проекте ничего
 * нет», и модель обязана так ответить.
 */

export interface DigestFinding {
  ruleId: string;
  severity: string;
  /** Сколько страниц затронуто. */
  count: number;
  sampleUrls: readonly string[];
  /** Человекочитаемые сообщения находок (data.message) — для лексического retrieval. */
  sampleMessages: readonly string[];
}

export interface DigestCrawl {
  runId: string;
  pages: number;
  links: number;
}

export interface DigestPosition {
  phrase: string;
  engine: string;
  region: string;
  /** `YYYY-MM-DD`. */
  date: string;
  position: number | null;
  url: string | null;
  status: string;
}

export interface DigestFilter {
  url: string | null;
  verdict: string;
  confidence: number;
  checkedAt: string;
}

export interface DigestNeuro {
  engine: string;
  date: string;
  promptsChecked: number;
  mentionRate: number | null;
  citationRate: number | null;
  sov: number | null;
  geoRank: number | null;
}

export interface DigestCompetitor {
  domain: string;
  name: string | null;
  siteType: string | null;
}

export interface DigestTodo {
  taskKey: string;
  titleRu: string;
  priority: number;
  status: string;
  scope: string;
  affected: readonly string[];
}

export interface DigestFindingsSummary {
  total: number;
  critical: number;
  warning: number;
  info: number;
}

export interface ProjectDigest {
  domain: string | null;
  crawl: DigestCrawl | null;
  /** Счётчики находок по важности; null — находок нет. */
  findingsSummary: DigestFindingsSummary | null;
  findings: readonly DigestFinding[];
  positions: readonly DigestPosition[];
  filters: readonly DigestFilter[];
  neuro: readonly DigestNeuro[];
  competitors: readonly DigestCompetitor[];
  todos: readonly DigestTodo[];
}

const SEVERITY_RU: Record<string, string> = {
  critical: "критичная",
  warning: "предупреждение",
  info: "информация",
};

function percent(value: number | null): string {
  if (value === null) return "нет данных";
  return `${(value * 100).toFixed(1)}%`;
}

function numberOr(value: number | null): string {
  return value === null ? "нет данных" : String(value);
}

export function buildProjectDocs(digest: ProjectDigest): RetrievalDoc[] {
  const docs: RetrievalDoc[] = [];

  if (digest.crawl) {
    docs.push({
      ref: `crawl:${digest.crawl.runId}`,
      kind: "crawl",
      title: `Краул проекта${digest.domain ? ` (${digest.domain})` : ""}`,
      text:
        `Последний краул: страниц ${digest.crawl.pages}, внутренних ссылок ${digest.crawl.links}.` +
        (digest.domain ? ` Домен проекта: ${digest.domain}.` : ""),
    });
  }

  if (digest.findingsSummary) {
    const summary = digest.findingsSummary;
    docs.push({
      ref: "findings:summary",
      kind: "finding",
      title: "Сводка находок проекта",
      text:
        `Сводка находок проекта: всего ${summary.total}, критичных ${summary.critical}, ` +
        `предупреждений ${summary.warning}, информационных ${summary.info}.`,
    });
  }

  for (const finding of digest.findings) {
    const severityRu = SEVERITY_RU[finding.severity] ?? finding.severity;
    docs.push({
      ref: `finding:${finding.ruleId}`,
      kind: "finding",
      title: `Находка ${finding.ruleId} (${severityRu})`,
      text:
        `Правило ${finding.ruleId}, важность ${severityRu} (${finding.severity}), затронуто страниц: ${finding.count}.` +
        (finding.sampleMessages.length > 0
          ? ` Сообщения: ${finding.sampleMessages.slice(0, 3).join("; ")}.`
          : "") +
        (finding.sampleUrls.length > 0
          ? ` Примеры URL: ${finding.sampleUrls.slice(0, 3).join(", ")}.`
          : ""),
    });
  }

  for (const position of digest.positions) {
    docs.push({
      ref: `position:${position.phrase}`,
      kind: "position",
      title: `Позиция «${position.phrase}»`,
      text:
        `Запрос «${position.phrase}», движок ${position.engine}, регион ${position.region}, ` +
        `дата ${position.date}: позиция ${numberOr(position.position)}, ` +
        `URL ${position.url ?? "не определён"}, статус ${position.status}.`,
    });
  }

  for (const filter of digest.filters) {
    docs.push({
      ref: `filter:${filter.url ?? filter.checkedAt}`,
      kind: "filter",
      title: `Фильтры: ${filter.url ?? "без URL"}`,
      text:
        `Проверка фильтров ${filter.url ?? "(URL не указан)"}: вердикт ${filter.verdict}, ` +
        `уверенность ${percent(filter.confidence)}, дата ${filter.checkedAt}.`,
    });
  }

  for (const neuro of digest.neuro) {
    docs.push({
      ref: `neuro:${neuro.engine}`,
      kind: "neuro",
      title: `Нейро-видимость ${neuro.engine}`,
      text:
        `Движок ${neuro.engine}, дата ${neuro.date}: промптов ${neuro.promptsChecked}, ` +
        `упоминания ${percent(neuro.mentionRate)}, цитирования ${percent(neuro.citationRate)}, ` +
        `доля голоса ${percent(neuro.sov)}, GEO Rank ${numberOr(neuro.geoRank)}.`,
    });
  }

  for (const competitor of digest.competitors) {
    docs.push({
      ref: `competitor:${competitor.domain}`,
      kind: "competitor",
      title: `Конкурент ${competitor.domain}`,
      text:
        `Конкурент ${competitor.domain}` +
        (competitor.name ? ` (${competitor.name})` : "") +
        (competitor.siteType ? `, тип сайта ${competitor.siteType}` : "") +
        ".",
    });
  }

  for (const todo of digest.todos) {
    docs.push({
      ref: `todo:${todo.taskKey}`,
      kind: "todo",
      title: `TO DO: ${todo.titleRu}`,
      text:
        `Задача «${todo.titleRu}», приоритет ${todo.priority}, статус ${todo.status}, ` +
        `область ${todo.scope}` +
        (todo.affected.length > 0 ? `, затронуто: ${todo.affected.slice(0, 5).join(", ")}` : "") +
        ".",
    });
  }

  return docs;
}

export function countByKind(docs: readonly RetrievalDoc[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const doc of docs) counts[doc.kind] = (counts[doc.kind] ?? 0) + 1;
  return counts;
}
