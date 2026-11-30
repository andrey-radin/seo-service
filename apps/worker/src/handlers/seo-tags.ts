import {
  RULES,
  approximatePixelWidth,
  extractPageFacts,
  type PageFacts,
  type RuleContext,
  type RuleFinding,
} from "@seo/core";
import type { fetchPage } from "@seo/crawler";
import { mapWithConcurrency } from "./concurrency";
import { DEFAULT_MAX_URLS, uniqueUrls } from "./urls";

/**
 * F-T1-10 «SEO-теги списка URL»: Title/Description/H1 по списку адресов,
 * проверки дублей и длин, детерминированный генератор TDH по шаблону.
 *
 * Честность: LLM-генерация (F4) здесь не имитируется. Без `generate` строки
 * генерации пусты, без `template` — тоже, с прямым текстом «нужен шаблон».
 */

export interface SeoTagRow {
  url: string;
  finalUrl: string | null;
  status: number | null;
  title: string | null;
  titlePx: number | null;
  description: string | null;
  descriptionPx: number | null;
  h1: string[];
  h1Count: number;
  /** id правил §17.22, сработавших на странице. */
  issues: string[];
  error: string | null;
}

export interface DuplicateGroup {
  /** Первое встреченное значение (как в HTML). */
  value: string;
  count: number;
  urls: string[];
}

export interface GeneratedTag {
  url: string;
  title: string;
  titlePx: number;
  description: string | null;
  descriptionPx: number | null;
  /** Проблемы самого шаблона (пустой плейсхолдер, длина вне диапазона). */
  issues: string[];
}

export interface SeoTagsGeneration {
  enabled: boolean;
  template: string | null;
  /** Почему строк нет/что ограничено — без «пусто и непонятно». */
  note: string | null;
  rows: GeneratedTag[];
}

export interface OwnPageTagRecommendation {
  url: string;
  field: "title" | "description" | "h1";
  severity: "warning" | "critical";
  current: string | null;
  suggested: string;
  rationale: string;
}

export interface SeoTagsReport {
  checkedAt: string;
  urlCount: number;
  checked: number;
  failed: number;
  rows: SeoTagRow[];
  ownRows: SeoTagRow[];
  recommendations: OwnPageTagRecommendation[];
  findingsCount: number;
  duplicates: { titles: DuplicateGroup[]; descriptions: DuplicateGroup[] };
  generation: SeoTagsGeneration;
  /** F-T2-21: честные пометки шага (пустая выдача SERP и т.п.). */
  notes?: readonly string[];
}

export interface SeoTagsInput {
  urls: readonly string[];
  ownUrls?: readonly string[];
  template: string | null;
  generate: boolean;
  thresholds: Readonly<Record<string, number>>;
}

export interface SeoTagsDeps {
  loader: typeof fetchPage;
  timeoutMs: number;
  maxBytes?: number;
  /** Сколько URL проверять за один шаг (по умолчанию 1000 — как в схеме инструмента). */
  maxUrls?: number;
}

const MAX_CONCURRENCY = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;

export { DEFAULT_MAX_URLS, uniqueUrls } from "./urls";

export function normalizedTagValue(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.replace(/\s+/g, " ").trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

/** Дубли внутри списка: правило §17.22 одностраничное, поэтому дубли живут в отчёте. */
export function duplicateTags(
  rows: readonly Pick<SeoTagRow, "url" | "title" | "description">[],
): { titles: DuplicateGroup[]; descriptions: DuplicateGroup[] } {
  const collect = (field: "title" | "description"): DuplicateGroup[] => {
    const groups = new Map<string, DuplicateGroup>();
    for (const row of rows) {
      const value = row[field];
      const key = normalizedTagValue(value);
      if (!key || !value) continue;
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        existing.urls.push(row.url);
      } else {
        groups.set(key, { value, count: 1, urls: [row.url] });
      }
    }
    return [...groups.values()]
      .filter((group) => group.count > 1)
      .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));
  };

  return { titles: collect("title"), descriptions: collect("description") };
}

function isHtml(facts: { contentType: string | null }): boolean {
  if (!facts.contentType) return true;
  const type = facts.contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

function rowFromFacts(url: string, facts: PageFacts): SeoTagRow {
  return {
    url,
    finalUrl: facts.finalUrl,
    status: facts.status,
    title: facts.title,
    titlePx: facts.title ? approximatePixelWidth(facts.title) : null,
    description: facts.description,
    descriptionPx: facts.description ? approximatePixelWidth(facts.description) : null,
    h1: facts.h1,
    h1Count: facts.h1.length,
    issues: [],
    error: null,
  };
}

export function emptyRow(url: string, error: string, status: number | null = null): SeoTagRow {
  return {
    url,
    finalUrl: null,
    status,
    title: null,
    titlePx: null,
    description: null,
    descriptionPx: null,
    h1: [],
    h1Count: 0,
    issues: [],
    error,
  };
}

/** Плейсхолдеры шаблона TDH: {title} {description} {h1} {path} {host}. */
export function renderTemplate(template: string, row: SeoTagRow): string {
  const source: Record<string, string> = {
    title: row.title ?? "",
    description: row.description ?? "",
    h1: row.h1[0] ?? "",
    path: pathOf(row.url),
    host: hostOfUrl(row.url),
  };
  return template
    .replace(/\{(title|description|h1|path|host)\}/g, (_, key: string) => source[key] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function pathOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl;
  }
}

function hostOfUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
}

export function splitTemplate(template: string): { title: string | null; description: string | null } {
  const lines = template
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return { title: lines[0] ?? null, description: lines[1] ?? null };
}

export function generateTags(
  rows: readonly SeoTagRow[],
  template: string | null,
  thresholds: Readonly<Record<string, number>>,
): SeoTagsGeneration {
  const split = template ? splitTemplate(template) : { title: null, description: null };

  if (!template || !split.title) {
    return {
      enabled: true,
      template,
      note: "нужен template: первая строка — Title, вторая (опц.) — Description; LLM-генерация — F4",
      rows: [],
    };
  }

  const minTitle = thresholds.titleMinPx ?? 200;
  const maxTitle = thresholds.titleMaxPx ?? 580;
  const minDescription = thresholds.descriptionMinPx ?? 400;
  const maxDescription = thresholds.descriptionMaxPx ?? 990;

  const generated: GeneratedTag[] = [];
  for (const row of rows) {
    if (row.error || row.status === null) continue;

    const issues: string[] = [];
    const title = renderTemplate(split.title, row);
    if (!title) {
      issues.push("шаблон дал пустой Title — проверьте плейсхолдеры");
      continue;
    }

    const placeholders: readonly string[] =
      split.title.match(/\{(title|description|h1|path|host)\}/g) ?? [];
    if (placeholders.includes("{h1}") && row.h1.length === 0) {
      issues.push("в шаблоне {h1}, но на странице нет H1 — подставлено пусто");
    }
    const titlePx = approximatePixelWidth(title);
    if (titlePx < minTitle || titlePx > maxTitle) {
      issues.push(`Title ${titlePx}px вне диапазона ${minTitle}–${maxTitle}px`);
    }

    let description: string | null = null;
    let descriptionPx: number | null = null;
    if (split.description) {
      description = renderTemplate(split.description, row);
      if (description.length === 0) description = null;
      if (description) {
        descriptionPx = approximatePixelWidth(description);
        if (descriptionPx < minDescription || descriptionPx > maxDescription) {
          issues.push(`Description ${descriptionPx}px вне диапазона ${minDescription}–${maxDescription}px`);
        }
      } else {
        issues.push("шаблон дал пустой Description");
      }
    }

    generated.push({ url: row.url, title, titlePx, description, descriptionPx, issues });
  }

  return { enabled: true, template, note: null, rows: generated };
}

function findingRuleIds(findings: readonly RuleFinding[], url: string): string[] {
  return findings.filter((finding) => finding.url === url).map((finding) => finding.ruleId);
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!;
}

export function buildOwnPageTagRecommendations(
  ownRows: readonly SeoTagRow[],
  competitorRows: readonly SeoTagRow[],
  thresholds: Readonly<Record<string, number>>,
): OwnPageTagRecommendation[] {
  const titleMin = thresholds.titleMinPx ?? 200;
  const titleMax = thresholds.titleMaxPx ?? 580;
  const descriptionMin = thresholds.descriptionMinPx ?? 400;
  const descriptionMax = thresholds.descriptionMaxPx ?? 990;
  const competitorTitle = median(competitorRows.flatMap((row) => row.titlePx === null ? [] : [row.titlePx]));
  const competitorDescription = median(competitorRows.flatMap((row) => row.descriptionPx === null ? [] : [row.descriptionPx]));
  const recommendations: OwnPageTagRecommendation[] = [];

  for (const row of ownRows) {
    if (row.error || row.status === null) continue;
    if (!row.title) {
      recommendations.push({
        url: row.url,
        field: "title",
        severity: "critical",
        current: null,
        suggested: "Добавить уникальный Title с основным запросом и названием проекта.",
        rationale: "У страницы отсутствует Title; поисковая выдача не может показать корректный заголовок.",
      });
    } else if ((row.titlePx ?? 0) < titleMin || (row.titlePx ?? 0) > titleMax) {
      recommendations.push({
        url: row.url,
        field: "title",
        severity: "warning",
        current: row.title,
        suggested: `Сократить или расширить Title до ${titleMin}–${titleMax}px, сохранив главный запрос.`,
        rationale: `Текущая ширина ${row.titlePx ?? 0}px${competitorTitle === null ? "" : `; медиана конкурентов ${Math.round(competitorTitle)}px`}.`,
      });
    }

    if (!row.description) {
      recommendations.push({
        url: row.url,
        field: "description",
        severity: "warning",
        current: null,
        suggested: "Написать уникальный Description с пользой страницы и следующим действием.",
        rationale: "У страницы отсутствует Description; сниппет будет собран автоматически.",
      });
    } else if ((row.descriptionPx ?? 0) < descriptionMin || (row.descriptionPx ?? 0) > descriptionMax) {
      recommendations.push({
        url: row.url,
        field: "description",
        severity: "warning",
        current: row.description,
        suggested: `Выровнять Description по ширине ${descriptionMin}–${descriptionMax}px без общих фраз.`,
        rationale: `Текущая ширина ${row.descriptionPx ?? 0}px${competitorDescription === null ? "" : `; медиана конкурентов ${Math.round(competitorDescription)}px`}.`,
      });
    }

    if (row.h1Count !== 1) {
      recommendations.push({
        url: row.url,
        field: "h1",
        severity: row.h1Count === 0 ? "critical" : "warning",
        current: row.h1.join(" | ") || null,
        suggested: row.h1Count === 0
          ? "Добавить один содержательный H1, совпадающий с темой страницы."
          : "Оставить один основной H1, остальные заголовки преобразовать в H2/H3.",
        rationale: `Сейчас H1: ${row.h1Count}; для ясной структуры нужен ровно один.`,
      });
    }
  }

  return recommendations.sort((left, right) =>
    left.url.localeCompare(right.url)
    || left.field.localeCompare(right.field),
  );
}

export interface SeoTagsAuditResult {
  report: SeoTagsReport;
  findings: RuleFinding[];
}

async function loadSeoTagPages(
  urls: readonly string[],
  deps: SeoTagsDeps,
): Promise<Array<{ row: SeoTagRow; facts: PageFacts | null }>> {
  const timeoutMs = deps.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_BYTES;
  return mapWithConcurrency(urls, MAX_CONCURRENCY, async (url) => {
    try {
      const page = await deps.loader(url, { timeoutMs, maxBytes });
      if (!isHtml({ contentType: page.contentType })) {
        const row = emptyRow(url, `не HTML (${page.contentType ?? "unknown"})`, page.status);
        row.finalUrl = page.finalUrl;
        return { row, facts: null };
      }
      const facts = extractPageFacts(page.body, page.finalUrl || url, {
        ttfbMs: page.ttfbMs,
        contentType: page.contentType,
      });
      facts.status = page.status;
      facts.finalUrl = page.finalUrl || url;
      facts.htmlBytes = page.bytes;
      return { row: rowFromFacts(url, facts), facts };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { row: emptyRow(url, message), facts: null };
    }
  });
}

export async function auditSeoTags(
  input: SeoTagsInput,
  deps: SeoTagsDeps,
): Promise<SeoTagsAuditResult> {
  const urls = uniqueUrls(input.urls, deps.maxUrls ?? DEFAULT_MAX_URLS);
  const ownUrls = uniqueUrls(input.ownUrls ?? [], deps.maxUrls ?? DEFAULT_MAX_URLS);
  const pages = await loadSeoTagPages(urls, deps);
  const ownPages = await loadSeoTagPages(ownUrls, deps);

  const ruleContext: RuleContext = {
    crawlablePages: Math.max(1, pages.filter((page) => page.facts !== null).length),
    thresholds: input.thresholds,
  };

  const findings: RuleFinding[] = [];
  for (const page of pages) {
    if (!page.facts) continue;
    for (const rule of RULES) {
      findings.push(...rule.evaluate(page.facts, ruleContext));
    }
  }

  const rows = pages.map((page) => ({
    ...page.row,
    issues: findingRuleIds(findings, page.row.url),
  }));
  const ownFindings = ownPages.flatMap((page) =>
    page.facts ? RULES.flatMap((rule) => rule.evaluate(page.facts!, ruleContext)) : [],
  );
  const ownRows = ownPages.map((page) => ({
    ...page.row,
    issues: findingRuleIds(ownFindings, page.row.url),
  }));
  const recommendations = buildOwnPageTagRecommendations(ownRows, rows, input.thresholds);

  const failed = rows.filter((row) => row.error !== null).length;
  const generation = input.generate
    ? generateTags(rows, input.template, input.thresholds)
    : { enabled: false, template: input.template, note: null, rows: [] };

  return {
    report: {
      checkedAt: new Date().toISOString(),
      urlCount: urls.length,
      checked: rows.length - failed,
      failed,
      rows,
      ownRows,
      recommendations,
      findingsCount: findings.length,
      duplicates: duplicateTags(rows),
      generation,
    },
    findings,
  };
}
