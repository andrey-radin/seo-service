import { createRequire } from "node:module";
import { domainToASCII, domainToUnicode } from "node:url";

/**
 * URL-нормализация и PSL (ТЗ §18.2–18.5). Версия участвует в манифесте run.
 */

export const URL_NORMALIZATION_VERSION = "2026-11-01.1";
export const PSL_VERSION = "2026-11-01";

/**
 * psl@1.15 typings are unreachable through package.json "exports" under
 * moduleResolution=bundler; use a typed require wrapper instead of ambient d.ts
 * so every consumer of @seo/shared sees the same declaration.
 */
interface PslApi {
  get(domain: string): string | null;
}
const psl = createRequire(import.meta.url)("psl") as PslApi;

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "yclid",
  "msclkid",
  "dclid",
  "_openstat",
  "from",
  "ref",
  "referrer",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "utm_name",
  "utm_reader",
  "utm_referrer",
  "utm_social",
  "utm_social-type",
]);

export function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return TRACKING_PARAMS.has(lower) || lower.startsWith("utm_");
}

export function normalizeHostname(hostname: string): string {
  const withoutDot = hostname.trim().toLowerCase().replace(/\.$/, "");
  const ascii = domainToASCII(withoutDot);
  if (!ascii) {
    throw new Error(`Invalid hostname: ${hostname}`);
  }
  return ascii;
}

export function hostnameToUnicode(hostname: string): string {
  return domainToUnicode(hostname);
}

/** Registrable domain строго через PSL; null — если PSL не распознал (не гадаем). */
export function registrableDomain(hostname: string): string | null {
  let ascii: string;
  try {
    ascii = normalizeHostname(hostname);
  } catch {
    return null;
  }
  try {
    const parsed = psl.get(ascii);
    return parsed ?? null;
  } catch {
    return null;
  }
}

export function sameRegistrableDomain(a: string, b: string): boolean {
  const left = registrableDomain(a);
  const right = registrableDomain(b);
  return Boolean(left && right && left === right);
}

export interface NormalizeUrlOptions {
  /** Оставлять fragment (по умолчанию отбрасывается). */
  keepFragment?: boolean;
  /** Не удалять tracking-параметры (для отладки/фикстур). */
  keepTrackingParams?: boolean;
  /** Добавлять завершающий слэш к непустому пути (по умолчанию убирать). */
  trailingSlash?: boolean;
}

export function normalizeUrl(rawUrl: string, options: NormalizeUrlOptions = {}): string {
  const url = new URL(rawUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${url.protocol}`);
  }

  url.hostname = normalizeHostname(url.hostname);
  if (
    (url.protocol === "https:" && url.port === "443") ||
    (url.protocol === "http:" && url.port === "80")
  ) {
    url.port = "";
  }

  const params = [...url.searchParams.entries()]
    .filter(([name]) => options.keepTrackingParams || !isTrackingParam(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const search = new URLSearchParams();
  for (const [name, value] of params) search.append(name, value);
  url.search = search.toString();

  let path = url.pathname.replace(/\/{2,}/g, "/");
  if (path !== "/") {
    path = options.trailingSlash ? `${path.replace(/\/$/, "")}/` : path.replace(/\/$/, "");
  }
  url.pathname = path || "/";
  url.hash = options.keepFragment ? url.hash : "";

  return url.toString();
}

/** Ключ дедупликации canonical-страниц: нормализованный URL без слэша/fragment. */
export function urlDedupKey(rawUrl: string): string {
  return normalizeUrl(rawUrl, { keepFragment: false }).replace(/\/$/, "");
}

export function hostOf(rawUrl: string): string | null {
  try {
    return normalizeHostname(new URL(rawUrl).hostname);
  } catch {
    return null;
  }
}

export type CrawlScopeKind = "domain" | "subdomain" | "folder" | "url_list";

export interface CrawlScopeInput {
  kind: CrawlScopeKind;
  baseUrl: string;
  includeSubdomains?: boolean;
  folderPath?: string;
  includePatterns?: readonly string[];
  excludePatterns?: readonly string[];
}

export interface CrawlScope {
  kind: CrawlScopeKind;
  host: string;
  registrable: string | null;
  includeSubdomains: boolean;
  folderPrefix: string | null;
  include: RegExp[];
  exclude: RegExp[];
}

export function buildCrawlScope(input: CrawlScopeInput): CrawlScope {
  const base = new URL(input.baseUrl);
  const host = normalizeHostname(base.hostname);
  const registrable = registrableDomain(host);
  const include = (input.includePatterns ?? []).map((pattern) => new RegExp(pattern));
  const exclude = (input.excludePatterns ?? []).map((pattern) => new RegExp(pattern));
  let folderPrefix: string | null = null;
  if (input.kind === "folder") {
    folderPrefix = input.folderPath ?? base.pathname;
    if (!folderPrefix.endsWith("/")) folderPrefix = `${folderPrefix}/`;
  }
  return {
    kind: input.kind,
    host,
    registrable,
    includeSubdomains: input.includeSubdomains ?? false,
    folderPrefix,
    include,
    exclude,
  };
}

export function isUrlInScope(scope: CrawlScope, rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = normalizeHostname(url.hostname);

  if (scope.kind === "subdomain") {
    if (host !== scope.host) return false;
  } else if (scope.includeSubdomains) {
    if (!scope.registrable || registrableDomain(host) !== scope.registrable) return false;
  } else if (host !== scope.host) {
    return false;
  }

  if (scope.kind === "folder" && scope.folderPrefix && !url.pathname.startsWith(scope.folderPrefix)) {
    return false;
  }

  const target = url.toString();
  if (scope.include.length > 0 && !scope.include.some((pattern) => pattern.test(target))) {
    return false;
  }
  if (scope.exclude.some((pattern) => pattern.test(target))) {
    return false;
  }
  return true;
}
