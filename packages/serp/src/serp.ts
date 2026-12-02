/**
 * SERP-слой (ТЗ §11): порт провайдера выдачи + детерминированные парсеры.
 *
 * Источники:
 *  - `cloud`   — Яндекс Search API v2 (платно, нужен ключ Yandex Cloud);
 *  - `browser` — Playwright (бесплатно, капча) — здесь только честный отказ,
 *                потому что рендер живёт в browser-lane и ещё не реализован;
 *  - `fixture` — детерминированные фикстуры для тестов и e2e.
 *
 * Парсинг отделён от транспорта: провайдер отдаёт «сырой» ответ, а
 * `parseYandexSerp` / `parseGoogleSerpHtml` считают organic и serp_features.
 * `organic_results` никогда не смешиваются с `serp_features` (реклама, карты,
 * маркет, видео, новости, быстрый ответ, Алиса/Нейро, AI Overview).
 *
 * Ключи не логируются и не попадают в результат. Платные data-API и
 * симуляция данных запрещены (§28); fixture-провайдер помечает себя
 * `provider: "fixture:*"`, чтобы такие строки нельзя было принять за живой сбор.
 */

import { Buffer } from "node:buffer";
import { normalizeHostname, registrableDomain } from "@seo/shared";
import { apiJson, type FetchLike } from "@seo/integrations";

export const SERP_ENGINES = ["yandex", "google"] as const;
export type SerpEngine = (typeof SERP_ENGINES)[number];

export const SERP_DEVICES = ["desktop", "mobile", "tablet"] as const;
export type SerpDevice = (typeof SERP_DEVICES)[number];

/** Метод сбора, который допускает схема `serp_cache.method` (§5.4). */
export type SerpCacheMethod = "cloud" | "browser";

export type SerpFailureReason =
  | "source_unavailable"
  | "engine_unavailable"
  | "captcha"
  | "rate_limited"
  | "provider_error"
  | "invalid_response";

export interface SerpRequest {
  engine: SerpEngine;
  query: string;
  /** Регион из справочника regions (для Яндекса — lr). */
  region: string;
  device: SerpDevice;
  depth: number;
}

export interface SerpOrganicResult {
  /** Индекс в organic-выдаче, 1-based. Реклама/фичи сюда не входят. */
  position: number;
  url: string;
  host: string;
  /** Registrable domain по PSL; null — PSL не распознал (не гадаем). */
  domain: string | null;
  title: string | null;
  snippet: string | null;
  highlights: string[];
}

export interface SerpFeatures {
  ads: number;
  maps: boolean;
  market: boolean;
  video: number;
  news: boolean;
  quickAnswer: boolean;
  alice: boolean;
  aiOverview: boolean;
  /** Google AI Mode (новое, декабрь 2026). */
  aiMode: boolean;
  knowledgePanel: boolean;
  /** Блоки, которые парсер увидел, но не классифицировал. */
  other: string[];
}

export type SerpOutcome =
  | {
      ok: true;
      provider: string;
      method: SerpCacheMethod;
      fetchedAt: string;
      organic: SerpOrganicResult[];
      features: SerpFeatures;
    }
  | {
      ok: false;
      provider: string;
      method: SerpCacheMethod;
      reason: SerpFailureReason;
      error: string;
    };

export interface SerpProvider {
  readonly id: string;
  readonly method: SerpCacheMethod;
  fetch(request: SerpRequest): Promise<SerpOutcome>;
}

// ---------------------------------------------------------------------------
// Нормализация organic/features
// ---------------------------------------------------------------------------

export function emptyFeatures(): SerpFeatures {
  return {
    ads: 0,
    maps: false,
    market: false,
    video: 0,
    news: false,
    quickAnswer: false,
    alice: false,
    aiOverview: false,
    aiMode: false,
    knowledgePanel: false,
    other: [],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
}

function asCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return 0;
}

function asFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value > 0;
  return false;
}

export function normalizeFeatures(raw: unknown): SerpFeatures {
  const base = emptyFeatures();
  const record = asRecord(raw);
  if (!record) return base;
  return {
    ads: asCount(record.ads),
    maps: asFlag(record.maps),
    market: asFlag(record.market),
    video: asCount(record.video),
    news: asFlag(record.news),
    quickAnswer: asFlag(record.quickAnswer),
    alice: asFlag(record.alice),
    aiOverview: asFlag(record.aiOverview),
    aiMode: asFlag(record.aiMode),
    knowledgePanel: asFlag(record.knowledgePanel),
    other: asStringArray(record.other),
  };
}

function hostOfUrl(rawUrl: string): { url: string; host: string; domain: string | null } | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = normalizeHostname(parsed.hostname);
    return { url: parsed.toString(), host, domain: registrableDomain(host) };
  } catch {
    return null;
  }
}

/** Приводит сырые элементы выдачи к строгому виду, отбрасывая не-http(s). */
export function normalizeOrganic(raw: unknown): SerpOrganicResult[] {
  if (!Array.isArray(raw)) return [];
  const result: SerpOrganicResult[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record) continue;
    const url = asString(record.url) ?? asString(record.link);
    if (!url) continue;
    const host = hostOfUrl(url);
    if (!host) continue;
    result.push({
      position: result.length + 1,
      url: host.url,
      host: host.host,
      domain: host.domain,
      title: asString(record.title),
      snippet: asString(record.snippet) ?? asString(record.passage) ?? asString(record.description),
      highlights: asStringArray(record.highlights),
    });
  }
  return result;
}

export interface ParsedSerp {
  organic: SerpOrganicResult[];
  features: SerpFeatures;
}

// ---------------------------------------------------------------------------
// Яндекс: Search API v2 (JSON)
// ---------------------------------------------------------------------------

/**
 * Разбирает JSON-ответ Search API v2.
 *
 * Контракт намеренно терпимый: принимает `documents`, `organic` или `results`
 * (имена полей отличаются между ревизиями API), сниппет — `snippet`/`passages`/
 * `passage`. Позиция всегда пересчитывается по порядку organic, 1-based.
 * `null` — ответ не похож на выдачу (это `invalid_response`, а не пустой ТОП).
 */
function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/<hlword>|<\/hlword>/g, "")
    .replace(/<[^>]+>/g, "");
}

function firstXmlTag(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}(?:\\b[^>]*>([\\s\\S]*?)</${tag}>|\\s*/>)`).exec(block);
  const value = match?.[1];
  return value !== undefined && value !== null ? decodeXmlText(value).trim() || null : null;
}

function xmlTagBlocks(block: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\b[^>]*>([\\s\\S]*?)</${tag}>|[^>]*/>)`, "g");
  const values: string[] = [];
  for (const match of block.matchAll(re)) {
    if (match[1] !== undefined) values.push(match[1]);
  }
  return values;
}

/**
 * Search API v2 (`POST /v2/web/search`): по умолчанию ответ — base64 XML в
 * `rawData`: `yandexsearch/response/results/grouping/group/doc`. Контракт
 * `parseYandexSerp` — `documents`, поэтому перегоняем XML в плоский вид.
 */
export function parseYandexSerpRawData(rawData: unknown): unknown {
  if (typeof rawData !== "string" || rawData.length === 0) return null;
  let xml: string;
  try {
    xml = Buffer.from(rawData, "base64").toString("utf8");
  } catch {
    return null;
  }

  const documents: Array<{
    url: string;
    title: string | null;
    passages: string[];
    snippet: string | null;
    highlights: string[];
  }> = [];
  for (const docBlock of xmlTagBlocks(xml, "doc")) {
    const url = firstXmlTag(docBlock, "url");
    if (!url) continue;
    const passages = xmlTagBlocks(docBlock, "passage")
      .map((passage) => decodeXmlText(passage).trim())
      .filter((passage) => passage.length > 0);
    const snippet = firstXmlTag(docBlock, "passage") ?? firstXmlTag(docBlock, "extended-text");
    documents.push({
      url,
      title: firstXmlTag(docBlock, "title"),
      passages,
      snippet,
      highlights: [],
    });
  }
  return documents.length > 0 ? documents : null;
}

export function parseYandexSerp(payload: unknown): ParsedSerp | null {
  const record = asRecord(payload);
  if (!record) return null;

  const candidates = [record.documents, record.organic, record.results, parseYandexSerpRawData(record.rawData)];
  const rawOrganic = candidates.find((value) => Array.isArray(value));
  if (!Array.isArray(rawOrganic)) return null;

  const organic = normalizeOrganic(
    rawOrganic.map((entry) => {
      const item = asRecord(entry);
      if (!item) return entry;
      const passages = asStringArray(item.passages);
      return {
        url: item.url ?? item.link,
        title: item.title ?? item.headline,
        snippet: item.snippet ?? item.passage ?? (passages.length > 0 ? passages.join(" … ") : null),
        highlights: item.highlights,
      };
    }),
  );

  return {
    organic,
    features: normalizeFeatures(record.features ?? record.serpFeatures),
  };
}

// ---------------------------------------------------------------------------
// Google: детерминированный парсер HTML-фикстуры
// ---------------------------------------------------------------------------

function stripTags(value: string): string {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHref(value: string): string {
  const decoded = value
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .replace(/&quot;/g, '"');
  // Google оборачивает внешние ссылки в /url?q=<target>&sa=...
  if (decoded.startsWith("/url?")) {
    try {
      const target = new URL(decoded, "https://www.google.com").searchParams.get("q");
      return target ?? decoded;
    } catch {
      return decoded;
    }
  }
  return decoded;
}

/**
 * Разбирает сохранённую HTML-выдачу Google. Это фикстурный парсер: он не
 * претендует на устойчивость к любой вёрстке, но детерминирован и отделяет
 * рекламу (`/aclk`) от organic.
 */
export function parseGoogleSerpHtml(html: string): ParsedSerp {
  const organic: SerpOrganicResult[] = [];
  const seen = new Set<string>();
  const features = emptyFeatures();

  const anchorPattern = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let anchor: RegExpExecArray | null;
  while ((anchor = anchorPattern.exec(html)) !== null) {
    const href = anchor[1] ?? "";
    if (href.includes("/aclk?") || href.includes("googleadservices")) {
      features.ads += 1;
      continue;
    }
    const target = decodeHref(href);
    if (!/^https?:\/\//i.test(target)) continue;
    if (/google\.(com|ru)\//i.test(target)) continue;
    if (seen.has(target)) continue;

    const title = stripTags(anchor[2] ?? "");
    if (!title) continue;

    const tail = html.slice(anchor.index + anchor[0].length, anchor.index + anchor[0].length + 800);
    const snippetMatch = /<(?:div|span|p)\b[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i.exec(tail);
    const snippet = snippetMatch ? stripTags(snippetMatch[1] ?? "") : null;

    seen.add(target);
    organic.push({
      position: organic.length + 1,
      url: target,
      host: (() => {
        try {
          return normalizeHostname(new URL(target).hostname);
        } catch {
          return "";
        }
      })(),
      domain: (() => {
        try {
          return registrableDomain(new URL(target).hostname);
        } catch {
          return null;
        }
      })(),
      title,
      snippet: snippet && snippet.length > 0 ? snippet : null,
      highlights: [],
    });
  }

  features.maps = /maps\.google\.|google\.[a-z.]+\/maps/i.test(html);
  features.news = /news\.google\.|data-attrid="news/i.test(html);
  features.video = (html.match(/youtube\.com\/watch/g) ?? []).length;
  // AI-фичи выдачи: маркеры документированы,
  // парсер фикстурный — универсальности к любой вёрстке не гарантируем.
  features.aiOverview = /AI Overview|data-attrid="AIOverview|ai-overview/i.test(html);
  features.aiMode = /data-attrid="AIMode|ai-mode|AI Mode/i.test(html);
  features.knowledgePanel = /class="[^"]*kp-|data-attrid="kc:/i.test(html);
  features.quickAnswer = /class="[^"]*featured|data-attrid="wa:/i.test(html);

  return { organic, features };
}

// ---------------------------------------------------------------------------
// GAP-02: Яндекс HTML-выдача (browser-метод) + сборка URL
// ---------------------------------------------------------------------------

/**
 * Яндекс заворачивает кликабельную ссылку органики в `/clck/jsredir?...&url=<encoded>`.
 * Разворачиваем в целевой URL; прямой href отдаём как есть. Не-http(s) → null.
 */
function yandexOrganicHref(href: string): string | null {
  let decoded = href.replace(/&amp;/g, "&");
  if (decoded.startsWith("//")) decoded = "https:" + decoded;
  if (!/^https?:\/\//i.test(decoded)) return null;
  try {
    const url = new URL(decoded);
    if (/\/clck\//i.test(url.pathname)) {
      const target = url.searchParams.get("url") ?? url.searchParams.get("u");
      if (target) return target;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Разбирает сохранённую HTML-выдачу Яндекса (browser-метод, не JSON API).
 * Фикстурный детерминированный парсер: органика — только `organic-serp-item__title-link`,
 * реклама (`ad-view`) и фичи (карты/новости/маркет) уходят в `serp_features`,
 * а не в `organic`. Устойчивость к любой вёрстке не гарантируется.
 */
export function parseYandexSerpHtml(html: string): ParsedSerp {
  const organic: SerpOrganicResult[] = [];
  const seen = new Set<string>();
  const features = emptyFeatures();

  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let anchor: RegExpExecArray | null;
  while ((anchor = anchorPattern.exec(html)) !== null) {
    const attrs = anchor[1] ?? "";
    const classMatch = /class="([^"]*)"/i.exec(attrs);
    if (!/organic-serp-item__title-link/i.test(classMatch?.[1] ?? "")) continue;
    const hrefMatch = /href="([^"]*)"/i.exec(attrs);
    const target = yandexOrganicHref(hrefMatch?.[1] ?? "");
    if (!target || seen.has(target)) continue;
    const title = stripTags(anchor[2] ?? "");
    if (!title) continue;

    const tail = html.slice(anchor.index + anchor[0].length, anchor.index + anchor[0].length + 600);
    const snippetMatch = /class="[^"]*text-textitter[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(tail);
    const snippet = snippetMatch ? stripTags(snippetMatch[1] ?? "") : null;

    let host = "";
    let domain: string | null = null;
    try {
      host = normalizeHostname(new URL(target).hostname);
      domain = registrableDomain(host);
    } catch {
      continue;
    }
    seen.add(target);
    organic.push({
      position: organic.length + 1,
      url: target,
      host,
      domain,
      title,
      snippet: snippet && snippet.length > 0 ? snippet : null,
      highlights: [],
    });
  }

  features.ads = (html.match(/class="[^"]*\bad-view\b|serp-item_ad\b|organicType="ad"/gi) ?? []).length;
  features.maps = /map-places-serp-view|yandex\.[a-z.]+\/maps/i.test(html);
  features.news = /news-serp-item|news\.yandex\./i.test(html);
  features.market = /market-serp-item|market\.yandex\./i.test(html);
  features.video = (html.match(/video-serializer|kinopoisk\.ru|youtube\.com\/watch/gi) ?? []).length;
  features.quickAnswer = /serp-card__answer|smart-answer/i.test(html);
  features.knowledgePanel = /knowledge-panel|serp-layout__right-side/i.test(html);
  // Нейро-ответ Яндекса (AI-блок выдачи): документированные маркеры разметки
  // organic-type="organicAIAnswer" и классы нейро-карточек (ai-serp-visibility).
  features.aiOverview = /organicAIAnswer|serp-card_neuro-answer|serp-card__ai-answer/i.test(html);

  return { organic, features };
}

/**
 * URL страницы выдачи для browser-запроса (§11.1). Регион Яндекса — числовой
 * `lr`; нечисленный регион не подставляем (не гадаем). Google — только browser,
 * `gl`/`hl` ru, `num` по глубине.
 */
export function buildSerpUrl(request: SerpRequest): string {
  if (request.engine === "google") {
    const url = new URL("https://www.google.com/search");
    url.searchParams.set("q", request.query);
    url.searchParams.set("gl", "ru");
    url.searchParams.set("hl", "ru");
    url.searchParams.set("num", String(Math.min(100, Math.max(10, request.depth))));
    url.searchParams.set("nfpr", "1");
    return url.toString();
  }
  const url = new URL("https://yandex.ru/search/");
  url.searchParams.set("text", request.query);
  if (/^\d+$/.test(request.region)) url.searchParams.set("lr", request.region);
  url.searchParams.set("noreclid", "1");
  url.searchParams.set("family", "no");
  return url.toString();
}

// ---------------------------------------------------------------------------
// Провайдеры
// ---------------------------------------------------------------------------

function failure(
  provider: string,
  method: SerpCacheMethod,
  reason: SerpFailureReason,
  error: string,
): SerpOutcome {
  return { ok: false, provider, method, reason, error };
}

function success(
  provider: string,
  method: SerpCacheMethod,
  parsed: ParsedSerp,
  depth: number,
): SerpOutcome {
  return {
    ok: true,
    provider,
    method,
    fetchedAt: new Date().toISOString(),
    organic: parsed.organic.slice(0, Math.max(1, depth)),
    features: parsed.features,
  };
}

export interface CloudSerpOptions {
  apiKey?: string;
  /** Не обязательно для `web/search`; используется в body, если задан. */
  folderId?: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
}

const DEFAULT_SEARCH_API = "https://searchapi.api.cloud.yandex.net/v2/web/search";

function mapHttpFailure(error: string): SerpFailureReason {
  if (/HTTP 429/.test(error)) return "rate_limited";
  if (/HTTP 5\d\d/.test(error)) return "source_unavailable";
  if (/HTTP 4\d\d/.test(error)) return "provider_error";
  return "source_unavailable";
}

/**
 * Яндекс Search API v2. Без ключа честно отдаёт `source_unavailable`:
 * подставлять фикстуры или «примерные» позиции запрещено (§11.2, §28).
 */
export function createCloudSerpProvider(options: CloudSerpOptions = {}): SerpProvider {
  const providerId = "yandex_search_api_v2";
  return {
    id: providerId,
    method: "cloud",
    async fetch(request) {
      if (request.engine !== "yandex") {
        return failure(
          providerId,
          "cloud",
          "source_unavailable",
          "Yandex Cloud Search API поддерживает только engine=yandex; Google — только browser",
        );
      }
      if (!options.apiKey) {
        return failure(
          providerId,
          "cloud",
          "source_unavailable",
          "нет ключа Yandex Search API (YANDEX_SEARCH_API_KEY)",
        );
      }

      const endpoint = options.endpoint ?? DEFAULT_SEARCH_API;
      const body = {
        query: {
          searchType: "SEARCH_TYPE_RU",
          queryText: request.query,
          familyMode: "FAMILY_MODE_MODERATE",
          page: "0",
        },
        ...(options.folderId ? { folderId: options.folderId } : {}),
        lr: request.region,
      };

      const response = await apiJson(options.fetchImpl, endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Api-Key ${options.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        return failure(providerId, "cloud", mapHttpFailure(response.error), response.error);
      }

      const parsed = parseYandexSerp(response.json);
      if (!parsed) {
        return failure(providerId, "cloud", "invalid_response", "ответ Search API v2 не распознан");
      }
      return success(providerId, "cloud", parsed, request.depth);
    },
  };
}

export interface BrowserSerpTransportOptions {
  /** Браузерный транспорт воркера: URL выдачи → HTML страницы. */
  transport: (url: string, request: SerpRequest) => Promise<string>;
}

const CAPTCHA_MARKERS = /showCaptcha|Символы с картинки|unusual traffic|\/sorry\/|captcha-image|подтвердите, что запросы отправляли вы/i;
const LOGIN_MARKERS = /passport\.yandex|accounts\.google|login\.yandex/i;

/** Есть ли в HTML маркеры страницы выдачи (отличить пустой ТОП от «не выдача»). */
function looksLikeSerpHtml(engine: SerpEngine, html: string): boolean {
  if (engine === "google") {
    return /class="[^"]*\bg\b|role="web"|searchform|id="search"|data-async-context/i.test(html);
  }
  return /organic-serp-item|serp-layout|search-form|serp-header/i.test(html);
}

/**
 * Browser-метод SERP (§11.1, F5b): Playwright-транспорт воркера отдаёт HTML
 * выдачи, парсер считает organic/features. Без транспорта — честный
 * `engine_unavailable`. Капча и login-стена — отказ без имитации (§28):
 * solve-сервисы и обход капчи запрещены.
 */
export function createBrowserSerpProvider(options?: BrowserSerpTransportOptions): SerpProvider {
  const providerId = "browser";
  return {
    id: providerId,
    method: "browser",
    async fetch(request) {
      if (!options?.transport) {
        return failure(
          providerId,
          "browser",
          "engine_unavailable",
          "SERP через браузер не настроен: нет Playwright-транспорта (SERP_BROWSER_ENABLED=false)",
        );
      }
      const url = buildSerpUrl(request);
      let html: string;
      try {
        html = await options.transport(url, request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failure(providerId, "browser", "source_unavailable", `browser transport: ${message}`);
      }
      if (!html || html.trim().length === 0) {
        return failure(providerId, "browser", "source_unavailable", "браузер вернул пустой HTML");
      }
      if (CAPTCHA_MARKERS.test(html)) {
        return failure(providerId, "browser", "captcha", "выдача закрыта капчей — автоматический сбор остановлен (§28)");
      }
      if (LOGIN_MARKERS.test(html)) {
        return failure(providerId, "browser", "source_unavailable", "login_required: выдача требует входа в аккаунт");
      }
      const parsed = request.engine === "google" ? parseGoogleSerpHtml(html) : parseYandexSerpHtml(html);
      if (parsed.organic.length === 0 && !looksLikeSerpHtml(request.engine, html)) {
        return failure(providerId, "browser", "invalid_response", "HTML не похож на страницу выдачи (парсер не нашёл результатов)");
      }
      return success(providerId, "browser", parsed, request.depth);
    },
  };
}

export interface SerpFixtureEntry {
  /** Какой метод «изображает» фикстура; по умолчанию cloud. */
  method?: SerpCacheMethod;
  provider?: string;
  organic?: unknown;
  features?: unknown;
  failure?: { reason: SerpFailureReason; error: string };
}

/** Ключ фикстуры: engine|region|device|query (порядок фиксирован). */
export type SerpFixtureMap = Record<string, SerpFixtureEntry>;

export function serpFixtureKey(request: Pick<SerpRequest, "engine" | "region" | "device" | "query">): string {
  return [request.engine, request.region, request.device, request.query].join("|");
}

function findFixture(fixtures: SerpFixtureMap, request: SerpRequest): SerpFixtureEntry | null {
  const exact = fixtures[serpFixtureKey(request)];
  if (exact) return exact;
  const byQuery = fixtures[`${request.engine}|${request.query}`];
  if (byQuery) return byQuery;
  return fixtures["*"] ?? null;
}

/**
 * Детерминированный провайдер для тестов/e2e. `provider` в результате всегда
 * начинается с `fixture:`, поэтому такие строки отличимы от живого сбора.
 */
export function createFixtureSerpProvider(
  fixtures: SerpFixtureMap,
  defaultMethod: SerpCacheMethod = "cloud",
): SerpProvider {
  const providerId = "fixture:serp";
  return {
    id: providerId,
    method: defaultMethod,
    async fetch(request) {
      const entry = findFixture(fixtures, request);
      const method = entry?.method ?? defaultMethod;
      if (!entry) {
        return failure(
          providerId,
          method,
          "source_unavailable",
          `нет фикстуры для ${serpFixtureKey(request)}`,
        );
      }
      if (entry.failure) {
        return failure(providerId, method, entry.failure.reason, entry.failure.error);
      }
      const parsed: ParsedSerp = {
        organic: normalizeOrganic(entry.organic),
        features: normalizeFeatures(entry.features),
      };
      const outcome = success(entry.provider ?? `${providerId}:${request.engine}`, method, parsed, request.depth);
      return outcome;
    },
  };
}

export interface SerpProviderSelection {
  provider: SerpProvider;
  /** true, если выбран fixture-провайдер (нужно для честных пометок). */
  fixture: boolean;
}

export interface SelectSerpProviderInput {
  request: SerpRequest;
  /** Разрешённый метод джобы (cloud|browser), null — не разрешён. */
  method: SerpCacheMethod | null;
  cloud?: CloudSerpOptions;
  /** Фикстуры для тестов/e2e (в обычном запуске отсутствуют). */
  fixtures?: SerpFixtureMap;
  /** Браузерный транспорт для browser-метода (GAP-02). */
  browserTransport?: BrowserSerpTransportOptions["transport"];
}

/**
 * Выбор провайдера. Фикстуры имеют приоритет только если они явно переданы
 * (тесты/e2e через SERP_FIXTURE_FILE); в обычном запуске их нет.
 * При `browser` передаётся transport или честный `engine_unavailable`.
 */
export function selectSerpProvider(input: SelectSerpProviderInput): SerpProviderSelection {
  if (input.fixtures) {
    const entry = findFixture(input.fixtures, input.request);
    if (entry) {
      return {
        provider: createFixtureSerpProvider(input.fixtures, entry.method ?? input.method ?? "cloud"),
        fixture: true,
      };
    }
  }
  if (input.method === "cloud") {
    return { provider: createCloudSerpProvider(input.cloud), fixture: false };
  }
  return {
    provider: createBrowserSerpProvider(
      input.browserTransport ? { transport: input.browserTransport } : undefined,
    ),
    fixture: false,
  };
}

/** Загрузка фикстур из JSON-файла (e2e/тесты); ошибки формата — явные. */
export function parseSerpFixtures(raw: unknown): SerpFixtureMap {
  const record = asRecord(raw);
  if (!record) throw new Error("SERP fixtures: ожидался JSON-объект");
  const fixtures: SerpFixtureMap = {};
  for (const [key, value] of Object.entries(record)) {
    const entry = asRecord(value);
    if (!entry) throw new Error(`SERP fixtures: ${key} должен быть объектом`);
    fixtures[key] = entry as SerpFixtureEntry;
  }
  return fixtures;
}
