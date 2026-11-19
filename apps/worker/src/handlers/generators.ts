import { JobError } from "@seo/shared";
import { approximatePixelWidth } from "@seo/core";

/**
 * F-T1-15 «Генераторы»: robots.txt, sitemap.xml, JSON-LD, UTM и превью сниппета.
 *
 * Всё считается локально и детерминированно по `params` — никаких сетевых вызовов
 * и никакой «догадки» о содержимом сайта. Если параметров не хватает, генератор
 * падает `validation` или пишет предупреждение, а не подставляет выдуманные данные.
 */

export const GENERATOR_KINDS = [
  "robots",
  "sitemap",
  "jsonld",
  "utm",
  "snippet_preview",
] as const;
export type GeneratorKind = (typeof GENERATOR_KINDS)[number];

export const GENERATOR_LIMITS = {
  /** Максимум URL в сгенерированном sitemap.xml. */
  maxSitemapUrls: 50_000,
  /** Предел длины строки robots-директивы (защита от мусора на входе). */
  maxRobotsLine: 2_000,
} as const;

const CHANGEFREQ = new Set(["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"]);

const REQUIRED_JSONLD_FIELDS: Record<string, readonly string[]> = {
  Organization: ["name", "url"],
  WebSite: ["name", "url"],
  BreadcrumbList: ["itemListElement"],
  Article: ["headline", "author", "datePublished"],
  Product: ["name"],
  FAQPage: ["mainEntity"],
  LocalBusiness: ["name", "address"],
};

export interface GeneratorReport {
  checkedAt: string;
  kind: GeneratorKind;
  domain: string;
  /** Текстовый результат (robots.txt / sitemap.xml / JSON-LD / UTM-ссылка). */
  output: string | null;
  /** Структурированный результат превью сниппета. */
  preview: SnippetPreview | null;
  notes: string[];
  warnings: string[];
}

export interface SnippetPreview {
  title: string;
  description: string;
  url: string;
  breadcrumbs: Array<{ name: string; url: string | null }>;
  titlePx: number;
  titleMaxPx: number;
  descriptionPx: number;
  descriptionMaxPx: number;
  /** Заголовок/описание обрезаны до порога — в превью показано то, что влезет. */
  titleTruncated: boolean;
  descriptionTruncated: boolean;
  titleTooLong: boolean;
  descriptionTooLong: boolean;
}

export interface GeneratorThresholds {
  titleMaxPx: number;
  descriptionMaxPx: number;
}

export const DEFAULT_GENERATOR_THRESHOLDS: GeneratorThresholds = {
  titleMaxPx: 580,
  descriptionMaxPx: 990,
};

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizePath(value: string): string | null {
  if (value === "*" || value === "/") return value;
  return value.startsWith("/") ? value : null;
}

function sameHost(url: URL, domain: string): boolean {
  const host = domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  return url.hostname.toLowerCase() === host || url.hostname.toLowerCase() === `www.${host}`;
}

function truncateToPx(text: string, maxPx: number): { text: string; truncated: boolean } {
  if (approximatePixelWidth(text) <= maxPx) return { text, truncated: false };
  const ellipsis = "…";
  let result = "";
  for (const char of text) {
    if (approximatePixelWidth(`${result}${char}${ellipsis}`) > maxPx) break;
    result += char;
  }
  return { text: `${result.trimEnd()}${ellipsis}`, truncated: true };
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

export interface RobotsGroupInput {
  userAgent: string;
  allow: string[];
  disallow: string[];
  crawlDelay: number | null;
}

export function robotsGroups(params: Record<string, unknown>, warnings: string[]): RobotsGroupInput[] {
  const rawGroups = Array.isArray(params.groups) ? params.groups : [];
  const groups: RobotsGroupInput[] = [];

  const clean = (values: unknown, label: string): string[] => {
    const result: string[] = [];
    for (const raw of asStringArray(values)) {
      const path = normalizePath(raw);
      if (path === null) {
        warnings.push(`${label}: «${raw}» не начинается с «/» — пропущено`);
        continue;
      }
      result.push(path);
    }
    return result;
  };

  for (const raw of rawGroups) {
    const group = asRecord(raw);
    const agent = group ? asString(group.userAgent) ?? asString(group.agent) : null;
    if (!group || !agent) {
      warnings.push("robots: группа без userAgent пропущена");
      continue;
    }
    const crawlDelayRaw = group.crawlDelay;
    const crawlDelay =
      typeof crawlDelayRaw === "number" && Number.isFinite(crawlDelayRaw) && crawlDelayRaw >= 0
        ? crawlDelayRaw
        : null;
    if (crawlDelayRaw !== undefined && crawlDelay === null) {
      warnings.push(`robots: crawlDelay «${agent}» не число ≥ 0 — пропущен`);
    }
    groups.push({
      userAgent: agent,
      allow: clean(group.allow, `robots(${agent}).allow`),
      disallow: clean(group.disallow, `robots(${agent}).disallow`),
      crawlDelay,
    });
  }

  if (groups.length === 0) {
    // Без групп генерируем политику для всех: allow/disallow берём из корня params.
    groups.push({
      userAgent: "*",
      allow: clean(params.allow, "robots.allow"),
      disallow: clean(params.disallow, "robots.disallow"),
      crawlDelay: null,
    });
  }

  return groups;
}

export function generateRobots(
  params: Record<string, unknown>,
  warnings: string[],
): string {
  const groups = robotsGroups(params, warnings);
  const sitemaps = asStringArray(params.sitemaps);
  const lines: string[] = ["# robots.txt, сгенерирован seo-service"];

  groups.forEach((group, index) => {
    if (index > 0) lines.push("");
    lines.push(`User-agent: ${group.userAgent}`);
    for (const path of group.allow) lines.push(`Allow: ${path}`);
    for (const path of group.disallow) lines.push(`Disallow: ${path}`);
    if (group.crawlDelay !== null) lines.push(`Crawl-delay: ${group.crawlDelay}`);
  });

  if (sitemaps.length > 0) {
    lines.push("");
    for (const sitemap of sitemaps) {
      let parsed: URL;
      try {
        parsed = new URL(sitemap);
      } catch {
        warnings.push(`robots.sitemaps: «${sitemap}» не абсолютный URL — пропущено`);
        continue;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        warnings.push(`robots.sitemaps: «${sitemap}» не http(s) — пропущено`);
        continue;
      }
      lines.push(`Sitemap: ${parsed.toString()}`);
    }
  }

  const tooLong = lines.find((line) => line.length > GENERATOR_LIMITS.maxRobotsLine);
  if (tooLong) {
    throw new JobError("validation", `robots: строка длиннее ${GENERATOR_LIMITS.maxRobotsLine} символов`);
  }

  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// sitemap.xml
// ---------------------------------------------------------------------------

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
  changefreq: string | null;
  priority: number | null;
}

export function sitemapEntries(
  params: Record<string, unknown>,
  domain: string,
  warnings: string[],
): SitemapEntry[] {
  const raw = Array.isArray(params.urls) ? params.urls : [];
  const entries: SitemapEntry[] = [];

  for (const item of raw) {
    if (entries.length >= GENERATOR_LIMITS.maxSitemapUrls) {
      warnings.push(`sitemap: обрезан по лимиту ${GENERATOR_LIMITS.maxSitemapUrls} URL`);
      break;
    }

    const record = asRecord(item);
    const rawLoc = record ? asString(record.loc) : asString(item);
    if (!rawLoc) {
      warnings.push("sitemap: запись без loc пропущена");
      continue;
    }

    let url: URL;
    try {
      url = new URL(rawLoc);
    } catch {
      warnings.push(`sitemap: «${rawLoc}» не абсолютный URL — пропущено`);
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      warnings.push(`sitemap: «${rawLoc}» не http(s) — пропущено`);
      continue;
    }
    if (!sameHost(url, domain)) {
      warnings.push(`sitemap: «${rawLoc}» вне домена ${domain} — пропущено`);
      continue;
    }

    const changefreqRaw = record ? asString(record.changefreq) : null;
    let changefreq: string | null = null;
    if (changefreqRaw !== null) {
      if (CHANGEFREQ.has(changefreqRaw)) changefreq = changefreqRaw;
      else warnings.push(`sitemap: changefreq «${changefreqRaw}» не из списка — пропущен`);
    }

    const priorityRaw = record ? record.priority : undefined;
    let priority: number | null = null;
    if (typeof priorityRaw === "number" && Number.isFinite(priorityRaw)) {
      if (priorityRaw >= 0 && priorityRaw <= 1) priority = priorityRaw;
      else warnings.push(`sitemap: priority ${priorityRaw} вне [0..1] — пропущен`);
    }

    entries.push({
      loc: url.toString(),
      lastmod: record ? asString(record.lastmod) : null,
      changefreq,
      priority,
    });
  }

  return entries;
}

export function generateSitemap(
  params: Record<string, unknown>,
  domain: string,
  warnings: string[],
): string {
  const entries = sitemapEntries(params, domain, warnings);
  if (entries.length === 0) {
    throw new JobError("validation", "sitemap: нет ни одного валидного URL в params.urls");
  }

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const entry of entries) {
    lines.push("  <url>");
    lines.push(`    <loc>${escapeXml(entry.loc)}</loc>`);
    if (entry.lastmod) lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority !== null) lines.push(`    <priority>${entry.priority.toFixed(1)}</priority>`);
    lines.push("  </url>");
  }
  lines.push("</urlset>");
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

export function generateJsonLd(
  params: Record<string, unknown>,
  warnings: string[],
): string {
  const type = asString(params.type);
  if (!type) {
    throw new JobError("validation", "jsonld: нужен params.type (например, Organization)");
  }
  const data = asRecord(params.data);
  if (!data) {
    throw new JobError("validation", "jsonld: нужен params.data как объект schema.org");
  }

  const required = REQUIRED_JSONLD_FIELDS[type] ?? [];
  const missing = required.filter((field) => data[field] === undefined || data[field] === null);
  if (missing.length > 0) {
    // Не досочиняем поля: JSON-LD с выдуманными значениями хуже отсутствия разметки.
    throw new JobError(
      "validation",
      `jsonld: для ${type} не хватает обязательных полей: ${missing.join(", ")}`,
    );
  }

  const extra = Object.keys(data).filter((key) => key.startsWith("@") && key !== "@context" && key !== "@type");
  if (extra.length > 0) {
    warnings.push(`jsonld: поля ${extra.join(", ")} перезаписаны генератором`);
  }

  const payload = {
    "@context": "https://schema.org",
    "@type": type,
    ...data,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// UTM
// ---------------------------------------------------------------------------

export const UTM_FIELDS = ["source", "medium", "campaign", "term", "content"] as const;
export type UtmField = (typeof UTM_FIELDS)[number];

export interface UtmResult {
  url: string;
  params: Record<UtmField, string | null>;
}

export function buildUtmUrl(params: Record<string, unknown>): UtmResult {
  const rawUrl = asString(params.url);
  if (!rawUrl) throw new JobError("validation", "utm: нужен params.url");

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new JobError("validation", `utm: «${rawUrl}» не абсолютный URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new JobError("validation", "utm: url должен быть http(s)");
  }

  const values = {} as Record<UtmField, string | null>;
  for (const field of UTM_FIELDS) {
    const value = asString(params[field]);
    values[field] = value;
    if (!value) continue;
    url.searchParams.set(`utm_${field}`, value);
  }

  for (const field of ["source", "medium", "campaign"] as const) {
    if (!values[field]) {
      throw new JobError("validation", `utm: обязателен params.${field}`);
    }
  }

  return { url: url.toString(), params: values };
}

// ---------------------------------------------------------------------------
// snippet preview
// ---------------------------------------------------------------------------

export function buildSnippetPreview(
  params: Record<string, unknown>,
  domain: string,
  thresholds: GeneratorThresholds,
  notes: string[],
): SnippetPreview {
  const title = asString(params.title);
  const description = asString(params.description);
  const rawUrl = asString(params.url);
  if (!title || !description || !rawUrl) {
    throw new JobError("validation", "snippet_preview: нужны params.title, params.description и params.url");
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new JobError("validation", `snippet_preview: «${rawUrl}» не абсолютный URL`);
  }
  if (!sameHost(url, domain)) {
    throw new JobError("validation", `snippet_preview: URL вне домена ${domain}`);
  }

  const rawCrumbs = Array.isArray(params.breadcrumbs) ? params.breadcrumbs : [];
  const breadcrumbs: Array<{ name: string; url: string | null }> = [];
  for (const item of rawCrumbs) {
    const record = asRecord(item);
    const name = record ? asString(record.name) : asString(item);
    if (!name) continue;
    const href = record ? asString(record.url) : null;
    breadcrumbs.push({ name, url: href });
  }

  if (breadcrumbs.length === 0) {
    const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
    if (segments.length > 0) {
      breadcrumbs.push({ name: decodeURIComponent(url.hostname), url: `${url.origin}/` });
      let path = "";
      for (const segment of segments) {
        path += `/${segment}`;
        breadcrumbs.push({ name: decodeURIComponent(segment), url: `${url.origin}${path}` });
      }
      notes.push(
        "хлебные крошки не переданы: имена взяты из pathname как есть, без словаря и без " +
          "нормализации регистра — проверьте подписи перед публикацией",
      );
    }
  }

  const titleFit = truncateToPx(title, thresholds.titleMaxPx);
  const descriptionFit = truncateToPx(description, thresholds.descriptionMaxPx);
  const titlePx = approximatePixelWidth(title);
  const descriptionPx = approximatePixelWidth(description);

  return {
    title: titleFit.text,
    description: descriptionFit.text,
    url: url.toString(),
    breadcrumbs,
    titlePx,
    titleMaxPx: thresholds.titleMaxPx,
    descriptionPx,
    descriptionMaxPx: thresholds.descriptionMaxPx,
    titleTruncated: titleFit.truncated,
    descriptionTruncated: descriptionFit.truncated,
    titleTooLong: titlePx > thresholds.titleMaxPx,
    descriptionTooLong: descriptionPx > thresholds.descriptionMaxPx,
  };
}

// ---------------------------------------------------------------------------
// dispatcher
// ---------------------------------------------------------------------------

export interface GeneratorInput {
  kind: GeneratorKind;
  domain: string;
  params: Record<string, unknown>;
  thresholds?: GeneratorThresholds;
}

export function isGeneratorKind(value: unknown): value is GeneratorKind {
  return typeof value === "string" && (GENERATOR_KINDS as readonly string[]).includes(value);
}

export function runGenerator(input: GeneratorInput): GeneratorReport {
  const warnings: string[] = [];
  const notes: string[] = [];
  const thresholds = input.thresholds ?? DEFAULT_GENERATOR_THRESHOLDS;
  const base = {
    checkedAt: new Date().toISOString(),
    kind: input.kind,
    domain: input.domain,
  };

  switch (input.kind) {
    case "robots": {
      const output = generateRobots(input.params, warnings);
      return { ...base, output, preview: null, notes, warnings };
    }
    case "sitemap": {
      const output = generateSitemap(input.params, input.domain, warnings);
      return { ...base, output, preview: null, notes, warnings };
    }
    case "jsonld": {
      const output = generateJsonLd(input.params, warnings);
      return { ...base, output, preview: null, notes, warnings };
    }
    case "utm": {
      const result = buildUtmUrl(input.params);
      return { ...base, output: result.url, preview: null, notes, warnings };
    }
    case "snippet_preview": {
      const preview = buildSnippetPreview(input.params, input.domain, thresholds, notes);
      return { ...base, output: null, preview, notes, warnings };
    }
  }
}
