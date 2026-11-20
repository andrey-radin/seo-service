import { normalizeText } from "@seo/shared";
import type { ExtraFacts } from "./extra-audit";

/**
 * Извлечение фактов страницы (детерминированно, без сети).
 * Порт идей Krawlify parse.ts:40-133 / page_checks.py (см. NOTICE при копировании).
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
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const payload = match[1] ?? "";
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
    } catch {
      schemaTypes.push("__invalid_jsonld__");
    }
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
