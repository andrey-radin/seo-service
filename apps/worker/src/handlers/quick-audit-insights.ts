export interface QuickAuditPage {
  url: string;
  status: number | null;
  title: string | null;
  wordCount: number | null;
  metaRobots: string | null;
}

export interface QuickAuditLink {
  src: string;
  dst: string;
  internal: boolean;
}

export interface QuickAuditSitemap {
  onlyInSitemapUrls: readonly string[];
  onlyInCrawlUrls: readonly string[];
}

export interface QuickAuditInsights {
  nearDuplicates: Array<{ urls: string[]; titleSimilarity: number }>;
  orphans: string[];
  sitemapGaps: { onlyInSitemap: string[]; onlyInCrawl: string[] };
  linkingSummary: {
    pages: number;
    internalLinks: number;
    orphanCount: number;
    averageIncoming: number;
  };
  notes: string[];
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function urlKey(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/u, "");
    return url.toString();
  } catch {
    return value.trim();
  }
}

function tokens(value: string): Set<string> {
  return new Set(value.toLocaleLowerCase("ru-RU").match(/[a-zа-яё0-9]+/giu) ?? []);
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function eligible(page: QuickAuditPage): boolean {
  return page.status !== null && page.status >= 200 && page.status < 400
    && !/(?:^|[\s,])noindex(?:$|[\s,])/iu.test(page.metaRobots ?? "");
}

/** Deterministic insights over crawl evidence already stored for the run. */
export function buildQuickAuditInsights(input: {
  pages: readonly QuickAuditPage[];
  links: readonly QuickAuditLink[];
  sitemap: QuickAuditSitemap;
}): QuickAuditInsights {
  const pages = input.pages.filter(eligible);
  const pageByUrl = new Map(pages.map((page) => [urlKey(page.url), page]));
  const incoming = new Map<string, number>();
  let internalLinks = 0;

  for (const link of input.links) {
    if (!link.internal) continue;
    const src = urlKey(link.src);
    const dst = urlKey(link.dst);
    if (src === dst || !pageByUrl.has(dst)) continue;
    internalLinks += 1;
    incoming.set(dst, (incoming.get(dst) ?? 0) + 1);
  }

  const nearDuplicates: Array<{ urls: string[]; titleSimilarity: number }> = [];
  for (let left = 0; left < pages.length; left += 1) {
    const a = pages[left]!;
    if (!a.title) continue;
    const leftTokens = tokens(a.title);
    if (leftTokens.size < 3) continue;
    for (let right = left + 1; right < pages.length; right += 1) {
      const b = pages[right]!;
      if (!b.title) continue;
      const similarity = jaccard(leftTokens, tokens(b.title));
      if (similarity < 0.8) continue;
      nearDuplicates.push({
        urls: [a.url, b.url].sort(),
        titleSimilarity: round(similarity),
      });
      if (nearDuplicates.length >= 100) break;
    }
    if (nearDuplicates.length >= 100) break;
  }
  nearDuplicates.sort((a, b) => b.titleSimilarity - a.titleSimilarity || a.urls.join("\n").localeCompare(b.urls.join("\n")));

  const orphans = pages
    .filter((page) => (incoming.get(urlKey(page.url)) ?? 0) === 0)
    .map((page) => page.url)
    .sort();
  const notes: string[] = [];
  if (pages.length === 0) notes.push("нет данных краула для content/link-анализа");
  if (pages.length > 0 && internalLinks === 0) notes.push("в крауле нет внутренних ссылок — orphans не вычислены как сетевой граф");

  return {
    nearDuplicates,
    orphans,
    sitemapGaps: {
      onlyInSitemap: [...new Set(input.sitemap.onlyInSitemapUrls)].slice(0, 50),
      onlyInCrawl: [...new Set(input.sitemap.onlyInCrawlUrls)].slice(0, 50),
    },
    linkingSummary: {
      pages: pages.length,
      internalLinks,
      orphanCount: orphans.length,
      averageIncoming: pages.length === 0 ? 0 : round(internalLinks / pages.length, 2),
    },
    notes,
  };
}
