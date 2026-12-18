import { normalizeText } from "@seo/shared";
import type { ExtraFacts } from "./extra-audit";

/**
 * Извлечение фактов страницы (детерминированно, без сети).
 *
 */

export interface PageLink {
  href: string;
  rel: string | null;
  text: string;
}

export interface PageImage {
  src: string;
  alt: string | null;
}

export interface HreflangEntry {
  lang: string;
  href: string;
}

export interface PageFacts {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  title: string | null;
  description: string | null;
  h1: string[];
  h2: string[];
  canonical: string | null;
  metaRobots: string | null;
  lang: string | null;
  text: string;
  wordCount: number;
  images: PageImage[];
  links: PageLink[];
  schemaTypes: string[];
  /**
   * D: проблемы локальной валидации JSON-LD по обязательным свойствам
   * популярных Schema.org-типов («Тип: нет prop1, prop2»). Микродата
   * (itemprop) валидатором не покрывается — только подсчёт itemtype.
   */
  schemaIssues: string[];
  /** Только завершённые блоки JSON-LD. Микроданные не проходят эти проверки. */
  jsonLdChecks?: { syntax: boolean; requiredProperties: boolean };
  hreflang: HreflangEntry[];
  htmlBytes: number;
  ttfbMs: number | null;
  /**
   * F-T2-16: статические a11y/perf-сигналы. Заполняется только там, где нужен
   * (доп. аудит-категории), поэтому поле необязательное: правила вне аудита его
   * не видят, а краул не платит за лишний проход по HTML.
   */
  extra?: ExtraFacts;
}

function cleanText(value: string): string {
  return value.replace(/\u00A0/g, " ").replace(/[ \t]+/g, " ").trim();
}

function stripTags(html: string, foldYo = false): string {
  const text = cleanText(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'"),
  );
  // Текст для метрик приводится к «е» (normalizeText); заголовки/сниппеты — как в HTML.
  return foldYo ? normalizeText(text) : text;
}

function firstMatch(html: string, pattern: RegExp): string | null {
  const match = pattern.exec(html);
  return match?.[1] ? cleanText(match[1]) : null;
}

function allMatches(html: string, pattern: RegExp): string[] {
  const result: string[] = [];
  for (const match of html.matchAll(pattern)) {
    if (match[1]) result.push(cleanText(match[1]));
  }
  return result;
}

function attribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i");
  const match = pattern.exec(tag);
  return match?.[1] ?? null;
}

export interface ExtractOptions {
  ttfbMs?: number;
  contentType?: string | null;
}

export function extractPageFacts(
  html: string,
  url: string,
  options: ExtractOptions = {},
): PageFacts {
  const title = firstMatch(html, /<title[^>]*>([\s\S]*?)<\/title>/i);

  const metaTags = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => match[0]);
  const descriptionTag = metaTags.find((tag) => attribute(tag, "name")?.toLowerCase() === "description");
  const robotsTag = metaTags.find((tag) => attribute(tag, "name")?.toLowerCase() === "robots");

  const h1 = allMatches(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi).map((value) => stripTags(value)).filter(Boolean);
  const h2 = allMatches(html, /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi).map((value) => stripTags(value)).filter(Boolean);

  const canonical = firstMatch(
    html,
    /<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/i,
  ) ?? firstMatch(html, /<link\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i);

  const lang = firstMatch(html, /<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i);

  const links: PageLink[] = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((match) => {
      const tag = match[0];
      const href = attribute(tag, "href");
      if (!href) return null;
      return { href, rel: attribute(tag, "rel"), text: stripTags(match[1] ?? "") };
    })
    .filter((link): link is PageLink => Boolean(link));

  const images: PageImage[] = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => ({
    src: attribute(match[0], "src") ?? "",
    alt: attribute(match[0], "alt"),
  }));

  const hreflang: HreflangEntry[] = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((match) => match[0])
    .filter((tag) => attribute(tag, "rel")?.toLowerCase() === "alternate")
    .map((tag) => ({
      lang: attribute(tag, "hreflang") ?? "",
      href: attribute(tag, "href") ?? "",
    }))
    .filter((entry) => entry.lang && entry.href);

  const schemaTypes: string[] = [];
  const schemaIssues: string[] = [];
  const jsonLdChecks = { syntax: false, requiredProperties: false };

  /**
   * D: локальная валидация обязательных свойств популярных Schema.org типов
   * (аналог Rich Results Test по документации, без внешних API). Проверяются
   * только JSON-LD-объекты; находки — строки «Тип: нет prop».
   */
  const SCHEMA_REQUIRED_PROPS: Record<string, readonly string[]> = {
    Article: ["headline", "datePublished", "author"],
    NewsArticle: ["headline", "datePublished", "author"],
    BlogPosting: ["headline", "datePublished", "author"],
    Product: ["name", "offers"],
    FAQPage: ["mainEntity"],
    HowTo: ["name", "step"],
    BreadcrumbList: ["itemListElement"],
    Organization: ["name", "url"],
    LocalBusiness: ["name", "address", "telephone"],
    Event: ["name", "startDate", "location"],
    Recipe: ["name", "image"],
    VideoObject: ["name", "thumbnailUrl", "uploadDate"],
    JobPosting: ["title", "datePosted", "hiringOrganization"],
    Course: ["name", "description", "provider"],
  };

  const validateObject = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(validateObject);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const type = record["@type"];
    const types = typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
    for (const single of types) {
      const required = SCHEMA_REQUIRED_PROPS[single];
      if (required) {
        jsonLdChecks.requiredProperties = true;
        const missing = required.filter((prop) => record[prop] === undefined || record[prop] === null || record[prop] === "");
        if (missing.length > 0) {
          schemaIssues.push(`${single}: нет ${missing.join(", ")}`);
        }
      }
    }
    validateObject(record["@graph"]);
  };

  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const payload = match[1] ?? "";
    jsonLdChecks.syntax = true;
    try {
      const parsed: unknown = JSON.parse(payload);
      const collect = (value: unknown): void => {
        if (Array.isArray(value)) {
          value.forEach(collect);
          return;
        }
        if (value && typeof value === "object") {
          const record = value as Record<string, unknown>;
          const type = record["@type"];
          if (typeof type === "string") schemaTypes.push(type);
          if (Array.isArray(type)) type.forEach((item) => typeof item === "string" && schemaTypes.push(item));
          collect(record["@graph"]);
        }
      };
      collect(parsed);
      validateObject(parsed);
    } catch {
      schemaTypes.push("__invalid_jsonld__");
    }
  }

  // Microdata: типы из itemtype — чтобы правило schema_missing их тоже видело.
  for (const match of html.matchAll(/itemtype\s*=\s*["']https?:\/\/schema\.org\/([A-Za-z]+)["']/gi)) {
    const type = match[1];
    if (type) schemaTypes.push(type);
  }

  const text = stripTags(
    html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " "),
    true,
  );
  const wordCount = text ? text.split(/\s+/u).filter(Boolean).length : 0;

  return {
    url,
    finalUrl: url,
    status: options.ttfbMs === undefined ? 200 : 200,
    contentType: options.contentType ?? null,
    title,
    description: descriptionTag ? attribute(descriptionTag, "content") : null,
    h1,
    h2,
    canonical,
    metaRobots: robotsTag ? attribute(robotsTag, "content") : null,
    lang,
    text,
    wordCount,
    images,
    links,
    schemaTypes: [...new Set(schemaTypes)],
    schemaIssues,
    jsonLdChecks,
    hreflang,
    htmlBytes: Buffer.byteLength(html, "utf8"),
    ttfbMs: options.ttfbMs ?? null,
  };
}

/** Приблизительная ширина строки в пикселях (эвристика для TDH, не Chrome-рендер). */
const PX_BY_CHAR: Record<string, number> = {
  " ": 4,
  ".": 4,
  ",": 4,
  "'": 3,
  '"': 5,
  "!": 4,
  "(": 5,
  ")": 5,
  "-": 5,
};

export function approximatePixelWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (/[0-9]/.test(char)) width += 8;
    else if (/[A-Z]/.test(char)) width += 10;
    else if (/[a-z]/.test(char)) width += 8;
    else if (/[А-ЯЁ]/.test(char)) width += 11;
    else if (/[а-яё]/.test(char)) width += 9;
    else width += PX_BY_CHAR[char] ?? 8;
  }
  return width;
}
