import { JobError, urlDedupKey } from "@seo/shared";
import { fetchPage } from "@seo/crawler";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * tool_run (§15): реализован sitemap_audit — реальная сверка sitemap.xml
 * с результатами краула. Результат run-scoped и пишется в manifest.sitemap
 * (отдельной таблицы для tool-результатов §5.2 не предусматривает).
 */

const MAX_SITEMAPS = 20;
const MAX_SITEMAP_URLS = 50_000;

export interface SitemapAuditResult {
  found: boolean;
  sitemaps: string[];
  urlCount: number;
  crawledCount: number;
  inBoth: number;
  onlyInSitemap: number;
  onlyInCrawl: number;
}

export interface ToolRunHandlerOptions {
  /** Инъекция загрузчика (тесты): по умолчанию реальный fetch с SSRF. */
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
}

function locPattern(): RegExp {
  return /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
}

function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex\b/i.test(xml);
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function sitemapLocs(xml: string): string[] {
  const result: string[] = [];
  for (const match of xml.matchAll(locPattern())) {
    const value = decodeXmlEntities(match[1] ?? "").trim();
    if (value) result.push(value);
  }
  return result;
}

export function diffSitemapWithCrawl(
  sitemapUrls: Iterable<string>,
  crawledUrls: Iterable<string>,
): { inBoth: number; onlyInSitemap: number; onlyInCrawl: number } {
  const sitemapKeys = new Set<string>();
  for (const url of sitemapUrls) {
    try {
      sitemapKeys.add(urlDedupKey(url));
    } catch {
      continue;
    }
  }
  const crawledKeys = new Set<string>();
  for (const url of crawledUrls) {
    try {
      crawledKeys.add(urlDedupKey(url));
    } catch {
      continue;
    }
  }

  let inBoth = 0;
  let onlyInSitemap = 0;
  for (const key of sitemapKeys) {
    if (crawledKeys.has(key)) inBoth += 1;
    else onlyInSitemap += 1;
  }
  let onlyInCrawl = 0;
  for (const key of crawledKeys) {
    if (!sitemapKeys.has(key)) onlyInCrawl += 1;
  }
  return { inBoth, onlyInSitemap, onlyInCrawl };
}

async function auditSitemap(
  ctx: JobContext,
  store: DomainStore,
  origin: string,
  loader: typeof fetchPage,
  timeoutMs: number,
): Promise<SitemapAuditResult> {
  const candidates = new Set<string>([`${origin}/sitemap.xml`]);

  try {
    const robots = await loader(`${origin}/robots.txt`, { timeoutMs });
    if (robots.ok) {
      for (const line of robots.body.split(/\r?\n/)) {
        const match = /^\s*sitemap\s*:\s*(\S+)/i.exec(line);
        if (match?.[1]) candidates.add(match[1]);
      }
    }
  } catch (error) {
    ctx.log.warn("sitemap: robots.txt недоступен", {
      origin,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const visited = new Set<string>();
  const queue = [...candidates];
  const usedSitemaps: string[] = [];
  const pageUrls = new Set<string>();

  while (queue.length > 0 && usedSitemaps.length < MAX_SITEMAPS) {
    const url = queue.shift();
    if (!url || visited.has(url)) continue;
    visited.add(url);

    let loaded;
    try {
      loaded = await loader(url, { timeoutMs, maxBytes: 8 * 1024 * 1024 });
    } catch (error) {
      ctx.log.warn("sitemap: не удалось прочитать", {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!loaded.ok) continue;
    usedSitemaps.push(url);

    const locs = sitemapLocs(loaded.body);
    if (isSitemapIndex(loaded.body)) {
      for (const child of locs) {
        if (usedSitemaps.length + queue.length >= MAX_SITEMAPS) break;
        if (!visited.has(child)) queue.push(child);
      }
      continue;
    }
    for (const loc of locs) {
      if (pageUrls.size >= MAX_SITEMAP_URLS) break;
      pageUrls.add(loc);
    }
  }

  const crawled = await store.listCrawlPages(ctx.job.runId);
  const crawledUrls = crawled.map((page) => page.finalUrl ?? page.url);
  const diff = diffSitemapWithCrawl(pageUrls, crawledUrls);

  return {
    found: pageUrls.size > 0,
    sitemaps: usedSitemaps,
    urlCount: pageUrls.size,
    crawledCount: crawled.length,
    ...diff,
  };
}

export function createToolRunHandler(
  store: DomainStore,
  handlerOptions: ToolRunHandlerOptions = {},
): JobHandler {
  const loader = handlerOptions.fetchPageImpl ?? fetchPage;
  const timeoutMs = handlerOptions.timeoutMs ?? 20_000;

  return {
    id: "tool_run",
    kinds: ["tool_run"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const toolId = ctx.job.payload.toolId;
      if (toolId !== "sitemap_audit") {
        throw new JobError(
          "validation",
          `tool_run: инструмент ${typeof toolId === "string" ? toolId : "<none>"} не реализован`,
        );
      }

      const pages = await store.listCrawlPages(ctx.job.runId, 1);
      const first = pages[0];
      if (!first) {
        throw new JobError("validation", "tool_run: sitemap_audit требует результатов краула");
      }

      let origin: string;
      try {
        origin = new URL(first.url).origin;
      } catch {
        throw new JobError("validation", `tool_run: некорректный URL краула ${first.url}`);
      }

      const result = await auditSitemap(ctx, store, origin, loader, timeoutMs);
      await store.updateRunManifest(ctx.job.runId, {
        sitemap: { origin, ...result, checkedAt: new Date().toISOString() },
      });

      ctx.log.info("sitemap audit finished", { origin, ...result });

      return { completeness: 1 };
    },
  };
}
