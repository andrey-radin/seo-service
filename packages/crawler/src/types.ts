/**
 * Контракты краулера (§5.3, §11): транспорт отдельно от извлечения фактов.
 * Краулер отдаёт «сырой» ответ; факты страницы считает @seo/core (детерминированно).
 */

export interface FetchResult {
  /** Запрошенный URL (после нормализации). */
  url: string;
  /** URL после редиректов. */
  finalUrl: string;
  status: number;
  ok: boolean;
  /** Глубина от стартовой страницы (0 — старт). */
  depth: number;
  headers: Record<string, string>;
  contentType: string | null;
  /** Кодировка, определённая по заголовку/BOM/meta (§18.1). */
  charset: string;
  body: string;
  /** Размер тела в байтах (после обрезки — фактически прочитанный). */
  bytes: number;
  /** Тело обрезано по maxBytes. */
  truncated: boolean;
  /** Время до первого байта ответа, мс. */
  ttfbMs: number;
  /** Цепочка редиректов (без стартового URL). */
  redirects: string[];
}

/** Запрос к транспорту: уже прошедший SSRF-проверку URL + проверенный адрес. */
export interface TransportRequestOptions {
  headers: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
  /** DNS-pinning: адрес, к которому разрешено коннектиться (§8). */
  pinnedAddress?: string;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  truncated: boolean;
  /** Время до заголовков ответа, мс. */
  ttfbMs: number;
}

/** Транспорт: по умолчанию node:http(s) с DNS-pinning; в тестах подменяется. */
export type Transport = (url: string, options: TransportRequestOptions) => Promise<TransportResponse>;

export interface CrawlScopeSpec {
  kind: "domain" | "subdomain" | "folder" | "url_list";
  startUrl: string;
  includeSubdomains?: boolean;
  folderPath?: string;
  includePatterns?: readonly string[];
  excludePatterns?: readonly string[];
}

export interface FetchPolicyOptions {
  transport?: Transport;
  /** Инъекция DNS-резолвера (тесты); по умолчанию node:dns lookup all. */
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
  /** Внутренние адреса, разрешённые админом (тестовые стенды). */
  internalAllowlist?: readonly string[];
  allowedPorts?: readonly number[];
  userAgent?: string;
  headers?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface CrawlOptions extends FetchPolicyOptions {
  limit: number;
  /** Максимальная глубина от стартовой страницы (0 — только стартовая). */
  maxDepth?: number;
  /** Уважать robots.txt (по умолчанию да). */
  respectRobots?: boolean;
  /** Колбэк по каждой странице (persist/обработка); вызывается последовательно. */
  onPage?: (page: FetchResult) => Promise<void> | void;
  /** Колбэк ошибки отдельной страницы: краул продолжается. */
  onError?: (url: string, error: Error) => void;
}

export interface CrawlSummary {
  pages: FetchResult[];
  /** Ошибки по URL (страница не получена). */
  errors: Array<{ url: string; message: string }>;
  /** Страницы, пропущенные robots.txt. */
  blockedByRobots: string[];
  /** Достигнут ли лимит страниц. */
  limitReached: boolean;
}
