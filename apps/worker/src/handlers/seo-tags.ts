import {
  RULES,
  approximatePixelWidth,
  extractPageFacts,
  type PageFacts,
  type RuleContext,
  type RuleFinding,
} from "@seo/core";
import type { fetchPage } from "@seo/crawler";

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

export interface SeoTagsReport {
  checkedAt: string;
  urlCount: number;
  checked: number;
  failed: number;
  rows: SeoTagRow[];
  findingsCount: number;
  duplicates: { titles: DuplicateGroup[]; descriptions: DuplicateGroup[] };
  generation: SeoTagsGeneration;
}

export interface SeoTagsInput {
  urls: readonly string[];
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

const DEFAULT_MAX_URLS = 1_000;
const MAX_CONCURRENCY = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;

export function uniqueUrls(urls: readonly string[], limit = DEFAULT_MAX_URLS): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of urls) {
    if (result.length >= limit) break;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    url.hash = "";
    const href = url.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    result.push(href);
  }
  return result;
}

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

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await worker(item, index);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface SeoTagsAuditResult {
  report: SeoTagsReport;
  findings: RuleFinding[];
}

export async function auditSeoTags(
  input: SeoTagsInput,
  deps: SeoTagsDeps,
): Promise<SeoTagsAuditResult> {
  const urls = uniqueUrls(input.urls, deps.maxUrls ?? DEFAULT_MAX_URLS);
  const timeoutMs = deps.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_BYTES;

  const pages = await mapWithConcurrency(urls, MAX_CONCURRENCY, async (url) => {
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
      findingsCount: findings.length,
      duplicates: duplicateTags(rows),
      generation,
    },
    findings,
  };
}
