import {
  buildCrawlScope,
  isUrlInScope,
  normalizeUrl,
  urlDedupKey,
  type CrawlScope,
} from "@seo/shared";
import { CrawlAbortedError, DEFAULT_USER_AGENT, fetchPage } from "./fetch";
import { extractLinks } from "./links";
import { isAllowedByRobots, parseRobots, robotsUrlFor } from "./robots";
import type {
  CrawlOptions,
  CrawlScopeSpec,
  CrawlSummary,
  FetchPolicyOptions,
  FetchResult,
} from "./types";

/**
 * Обход сайта в пределах scope (§11.2): BFS, дедупликация по нормализованному
 * URL, robots.txt на origin, лимит страниц и глубины. Факты страницы здесь
 * НЕ извлекаются — это делает обработчик через @seo/core.
 */

const ROBOTS_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_DEPTH = 5;
const HTML_TYPES = ["text/html", "application/xhtml+xml"];

function fetchPolicy(options: CrawlOptions): FetchPolicyOptions {
  return {
    transport: options.transport,
    resolveHost: options.resolveHost,
    internalAllowlist: options.internalAllowlist,
    allowedPorts: options.allowedPorts,
    userAgent: options.userAgent,
    headers: options.headers,
    signal: options.signal,
    maxRedirects: options.maxRedirects,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
  };
}

function isHtmlPage(page: FetchResult): boolean {
  if (page.truncated) return false;
  if (!page.contentType) return true;
  const type = page.contentType.toLowerCase();
  return HTML_TYPES.some((candidate) => type.includes(candidate));
}

export async function crawlSite(
  scopeSpec: CrawlScopeSpec,
  options: CrawlOptions,
): Promise<CrawlSummary> {
  if (!Number.isInteger(options.limit) || options.limit <= 0) {
    throw new Error("crawl: limit must be a positive integer");
  }

  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const respectRobots = options.respectRobots !== false;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const policy = fetchPolicy(options);

  let startUrl: string;
  try {
    startUrl = normalizeUrl(scopeSpec.startUrl);
  } catch (error) {
    throw new Error(`crawl: invalid start url: ${error instanceof Error ? error.message : String(error)}`);
  }

  const scope: CrawlScope = buildCrawlScope({
    kind: scopeSpec.kind,
    baseUrl: startUrl,
    includeSubdomains: scopeSpec.includeSubdomains,
    folderPath: scopeSpec.folderPath,
    includePatterns: scopeSpec.includePatterns,
    excludePatterns: scopeSpec.excludePatterns,
  });

  const robotsCache = new Map<string, ReturnType<typeof parseRobots> | null>();
  const loadRobots = async (rawUrl: string): Promise<ReturnType<typeof parseRobots> | null> => {
    let origin: string;
    try {
      origin = new URL(rawUrl).origin;
    } catch {
      return null;
    }
    if (robotsCache.has(origin)) return robotsCache.get(origin) ?? null;

    let file: ReturnType<typeof parseRobots> | null = null;
    try {
      const robots = await fetchPage(robotsUrlFor(rawUrl), {
        ...policy,
        // robots.txt — обычный текст, JS-рендер не нужен и ломает разбор строк (§11.2).
        transport: options.robotsTransport ?? policy.transport,
        maxBytes: Math.min(ROBOTS_MAX_BYTES, options.maxBytes ?? ROBOTS_MAX_BYTES),
      });
      if (robots.ok) file = parseRobots(robots.body);
    } catch (error) {
      if (error instanceof CrawlAbortedError) throw error;
      // robots без ответа = «ограничений не заявлено» (HTTP 4xx/5xx/сеть).
      file = null;
    }
    robotsCache.set(origin, file);
    return file;
  };

  const pages: FetchResult[] = [];
  const errors: Array<{ url: string; message: string }> = [];
  const blockedByRobots: string[] = [];
  const visited = new Set<string>();
  const queued = new Set<string>([urlDedupKey(startUrl)]);
  const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
  let limitReached = false;

  while (queue.length > 0) {
    if (pages.length >= options.limit) {
      limitReached = true;
      break;
    }
    if (options.signal?.aborted) throw new CrawlAbortedError(startUrl);

    const current = queue.shift();
    if (!current) break;
    const key = urlDedupKey(current.url);
    if (visited.has(key)) continue;
    visited.add(key);

    if (respectRobots) {
      const robots = await loadRobots(current.url);
      if (!isAllowedByRobots(robots, current.url, userAgent)) {
        blockedByRobots.push(current.url);
        continue;
      }
    }

    let fetched: FetchResult;
    try {
      fetched = await fetchPage(current.url, policy);
    } catch (error) {
      if (error instanceof CrawlAbortedError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ url: current.url, message });
      options.onError?.(current.url, error instanceof Error ? error : new Error(message));
      continue;
    }

    const page: FetchResult = { ...fetched, depth: current.depth };
    pages.push(page);
    await options.onPage?.(page);

    if (scopeSpec.kind === "url_list") continue;
    if (current.depth >= maxDepth) continue;
    if (!isHtmlPage(page)) continue;

    for (const link of extractLinks(page.body, page.finalUrl)) {
      let normalized: string;
      try {
        normalized = normalizeUrl(link);
      } catch {
        continue;
      }
      if (!isUrlInScope(scope, normalized)) continue;
      const linkKey = urlDedupKey(normalized);
      if (queued.has(linkKey)) continue;
      queued.add(linkKey);
      queue.push({ url: normalized, depth: current.depth + 1 });
    }
  }

  return { pages, errors, blockedByRobots, limitReached };
}
