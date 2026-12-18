/**
 * Яндекс-интеграции: Вебмастер (v4), Метрика (v1), Wordstat (Search API v2).
 *
 * функции webmaster*, metrika*, wordstatFrequency.
 *
 * Токены/ключи передаются в заголовках, никогда не попадают в тело/логи.
 * Ключ для Wordstat: Authorization: Api-Key + x-folder-id (Yandex Cloud).
 */

import {
  type IntegrationKind,
  type IntegrationResult,
  type WebmasterHost,
  type WebmasterPoint,
  type MetrikaTotals,
  type MetrikaSourceRow,
  type MetrikaGoalRow,
  type MetrikaPeriod,
  type MetrikaChange,
  type WordstatPhrase,
  safeIntegrationResult,
} from "@seo/shared";
import { apiJson, type FetchLike } from "./http";

const WEBMASTER_URL = "https://api.webmaster.yandex.net/v4";
const METRIKA_URL = "https://api-metrika.yandex.net/stat/v1/data";
const METRIKA_MANAGEMENT_URL = "https://api-metrika.yandex.net/management/v1";
const WORDSTAT_URL = "https://search-api.cloud.yandex.net/v2/wordstat/phrases";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function dateError(value: string): string | null {
  if (!ISO_DATE.test(value)) return `Некорректная дата "${value}": нужен формат YYYY-MM-DD`;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return `Некорректная дата "${value}": нужен формат YYYY-MM-DD`;
  }
  return null;
}

function fail(kind: IntegrationKind, summary: string, error: string): IntegrationResult {
  return { ok: false, kind, summary, error };
}

function auth(prefix: string, token: string): Record<string, string> {
  return { Authorization: `${prefix} ${token}` };
}

// --- Яндекс.Вебмастер (OAuth-токен) ---

async function webmasterUserId(fetchImpl: FetchLike | undefined, token: string): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  const response = await apiJson<{ user_id?: unknown }>(fetchImpl, `${WEBMASTER_URL}/user/`, {
    headers: auth("OAuth", token),
  });
  if (!response.ok) return { ok: false, error: response.error };
  const userId = response.json?.user_id;
  if (userId === undefined || userId === null) {
    return { ok: false, error: "Не удалось получить user_id из ответа Вебмастера" };
  }
  return { ok: true, userId: String(userId) };
}

export interface WebmasterHostsInput {
  token: string;
  fetchImpl?: FetchLike;
}

export async function webmasterHosts(input: WebmasterHostsInput): Promise<IntegrationResult> {
  const summary = "Яндекс.Вебмастер: список хостов";
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const response = await apiJson<{ hosts?: Array<{ host_id?: unknown; unicode_host_url?: unknown; ascii_host_url?: unknown; verified?: unknown }> }>(
    input.fetchImpl,
    `${WEBMASTER_URL}/user/${user.userId}/hosts/`,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("webmaster", summary, response.error);

  const hosts: WebmasterHost[] = (response.json?.hosts ?? []).map((host) => ({
    hostId: String(host?.host_id ?? ""),
    url: String(host?.unicode_host_url ?? host?.ascii_host_url ?? ""),
    verified: Boolean(host?.verified),
  }));

  return safeIntegrationResult({
    ok: true,
    kind: "webmaster",
    summary: `Яндекс.Вебмастер: ${hosts.length} хостов`,
    data: { hosts },
  });
}

export interface WebmasterIndexingInput {
  token: string;
  hostId: string;
  fetchImpl?: FetchLike;
}

export async function webmasterIndexing(input: WebmasterIndexingInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Вебмастер: история индексации ${input.hostId}`;
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const dateTo = new Date().toISOString().slice(0, 10);
  const dateFrom = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // API v4: /indexing/history отдаёт HTTP-статусы робота, а число страниц в поиске —
  // /search-urls/in-search/history; исключённые страницы там не сообщаются — null.
  const url = `${WEBMASTER_URL}/user/${user.userId}/hosts/${encodeURIComponent(input.hostId)}/search-urls/in-search/history?date_from=${dateFrom}&date_to=${dateTo}`;
  const response = await apiJson<{ history?: Array<{ date?: unknown; value?: unknown }> }>(
    input.fetchImpl,
    url,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("webmaster", summary, response.error);

  const points: WebmasterPoint[] = (response.json?.history ?? [])
    .map((point) => ({
      date: String(point?.date ?? "").slice(0, 10),
      searchablePages: num(point?.value) ?? 0,
      excludedPages: null,
    }))
    .filter((point) => point.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const latest = points.at(-1) ?? null;
  const first = points[0];
  const change = latest && first && points.length > 1 ? latest.searchablePages - first.searchablePages : 0;
  const trend: "up" | "down" | "flat" = change > 0 ? "up" : change < 0 ? "down" : "flat";
  const trendText = trend === "up" ? "рост" : trend === "down" ? "снижение" : "без изменений";

  return safeIntegrationResult({
    ok: true,
    kind: "webmaster",
    summary: `Яндекс.Вебмастер ${input.hostId}: ${latest ? `${latest.searchablePages} страниц в индексе` : "нет данных"}, тренд ${trendText}`,
    data: { hostId: input.hostId, latest, trend, change, points },
  });
}

// --- Поисковые запросы Вебмастера (F-T1-07 / GAP-01) ---

export type WebmasterSortBy = "impressions" | "clicks" | "ctr" | "position";

export interface WebmasterQueryRow {
  queryId: string;
  query: string;
  impressions: number;
  clicks: number;
  ctr: number;
  avgShowPosition: number;
  avgClickPosition: number;
}

export interface WebmasterQueriesInput {
  token: string;
  hostId: string;
  startDate: string;
  endDate: string;
  limit?: number;
  sortBy?: WebmasterSortBy;
  fetchImpl?: FetchLike;
}

function webmasterIndicator(row: unknown, key: string): number {
  const indicators = (row as { indicators?: Record<string, unknown> })?.indicators ?? {};
  return num(indicators[key]) ?? 0;
}

function webmasterOrderBy(sortBy: WebmasterSortBy | undefined): string {
  return sortBy === "clicks" ? "TOTAL_CLICKS" : "TOTAL_SHOWS";
}

export function sortWebmasterQueries(rows: readonly WebmasterQueryRow[], sortBy: WebmasterSortBy): WebmasterQueryRow[] {
  const key = (r: WebmasterQueryRow): number => sortBy === "impressions" ? r.impressions : sortBy === "clicks" ? r.clicks : sortBy === "ctr" ? r.ctr : r.avgShowPosition;
  return [...rows].sort((a, b) => key(b) - key(a) || a.query.localeCompare(b.query));
}

/** GET /search-queries/popular с пагинацией; до `limit` строк, без выдумок. */
export async function webmasterQueries(input: WebmasterQueriesInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Вебмастер: поисковые запросы ${input.hostId}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("webmaster", summary, invalidDate);
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const total = typeof input.limit === "number" && input.limit > 0 ? Math.min(10_000, Math.trunc(input.limit)) : 1000;
  const pageSize = 500;
  const sortBy = input.sortBy ?? "impressions";
  const rows: WebmasterQueryRow[] = [];
  const base = `${WEBMASTER_URL}/user/${user.userId}/hosts/${encodeURIComponent(input.hostId)}/search-queries/popular`;

  for (let offset = 0; offset < total && offset < 3000; offset += pageSize) {
    const params = new URLSearchParams({
      order_by: webmasterOrderBy(sortBy),
      device_type_indicator: "ALL",
      date_from: input.startDate,
      date_to: input.endDate,
      offset: String(offset),
      limit: String(Math.min(pageSize, total - offset)),
    });
    for (const indicator of ["TOTAL_SHOWS", "TOTAL_CLICKS", "AVG_SHOW_POSITION", "AVG_CLICK_POSITION"]) params.append("query_indicator", indicator);
    const response = await apiJson<{ queries?: unknown[]; count?: unknown }>(input.fetchImpl, `${base}?${params.toString()}`, { headers: auth("OAuth", input.token) });
    if (!response.ok) return fail("webmaster", summary, response.error);
    const batch = (response.json?.queries ?? [])
      .map((row) => {
        const impressions = webmasterIndicator(row, "TOTAL_SHOWS");
        const clicks = webmasterIndicator(row, "TOTAL_CLICKS");
        return {
          queryId: String((row as { query_id?: unknown })?.query_id ?? ""),
          query: String((row as { query_text?: unknown })?.query_text ?? ""),
          impressions,
          clicks,
          ctr: impressions > 0 ? round(clicks / impressions, 4) : 0,
          avgShowPosition: round(webmasterIndicator(row, "AVG_SHOW_POSITION"), 2),
          avgClickPosition: round(webmasterIndicator(row, "AVG_CLICK_POSITION"), 2),
        };
      })
      .filter((row) => row.query);
    rows.push(...batch);
    if (batch.length < pageSize) break;
    if (rows.length >= total) break;
  }

  const sorted = sortWebmasterQueries(rows, sortBy).slice(0, total);
  return safeIntegrationResult({ ok: true, kind: "webmaster", summary: `${summary}: ${sorted.length}`, data: { queries: sorted } });
}

export interface WebmasterDailyQueryInput {
  token: string;
  hostId: string;
  startDate: string;
  endDate: string;
  fetchImpl?: FetchLike;
}

export interface WebmasterDailyRow {
  date: string;
  impressions: number;
  clicks: number;
  ctr: number | null;
  avgPosition: number | null;
}

/** GET /search-queries/all/history; дневные показы/клики/позиция без выдумок. */
export async function webmasterDaily(input: WebmasterDailyQueryInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Вебмастер: дневные поисковые срезы ${input.hostId}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("webmaster", summary, invalidDate);
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const params = new URLSearchParams({ device_type_indicator: "ALL", date_from: input.startDate, date_to: input.endDate });
  for (const indicator of ["TOTAL_SHOWS", "TOTAL_CLICKS", "AVG_SHOW_POSITION"]) params.append("query_indicator", indicator);
  const url = `${WEBMASTER_URL}/user/${user.userId}/hosts/${encodeURIComponent(input.hostId)}/search-queries/all/history?${params.toString()}`;
  const response = await apiJson<{ indicators?: Record<string, Array<{ date?: unknown; value?: unknown }>> }>(input.fetchImpl, url, { headers: auth("OAuth", input.token) });
  if (!response.ok) return fail("webmaster", summary, response.error);

  const byDate = new Map<string, WebmasterDailyRow>();
  const ind = response.json?.indicators ?? {};
  const merge = (key: string, apply: (row: WebmasterDailyRow, value: number) => void): void => {
    for (const point of ind[key] ?? []) {
      const date = String(point?.date ?? "").slice(0, 10);
      const value = num(point?.value);
      if (!date || value === null) continue;
      const row = byDate.get(date) ?? { date, impressions: 0, clicks: 0, ctr: null, avgPosition: null };
      apply(row, value);
      byDate.set(date, row);
    }
  };
  merge("TOTAL_SHOWS", (row, v) => { row.impressions = v; });
  merge("TOTAL_CLICKS", (row, v) => { row.clicks = v; });
  merge("AVG_SHOW_POSITION", (row, v) => { row.avgPosition = round(v, 2); });

  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map((row) => ({ ...row, ctr: row.impressions > 0 ? round(row.clicks / row.impressions, 4) : null }));
  return safeIntegrationResult({ ok: true, kind: "webmaster", summary: `${summary}: ${rows.length}`, data: { rows } });
}

// --- Внешние ссылки (Вебмастер, links/incoming) ---

export interface WebmasterLinksInput {
  token: string;
  hostId: string;
  /** Смещение пагинации (API отдаёт до 100 записей за вызов). */
  offset?: number;
  /** Лимит записей за вызов (1–100 по API v4, дефолт 50). */
  limit?: number;
  fetchImpl?: FetchLike;
}

/** Входящая внешняя ссылка (Вебмастер, «Ссылки → Внешние», links/external/samples). */
export interface WebmasterLink {
  sourceUrl: string;
  targetUrl: string;
  /** Дата обнаружения ссылки (YYYY-MM-DD). */
  discoveryDate: string;
  /** Дата последнего посещения роботом страницы-источника (YYYY-MM-DD). */
  lastAccessDate: string | null;
}

export async function webmasterLinks(input: WebmasterLinksInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Вебмастер: внешние ссылки ${input.hostId}`;
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const offset = typeof input.offset === "number" && input.offset >= 0 ? Math.trunc(input.offset) : 0;
  const limit =
    typeof input.limit === "number" && input.limit > 0
      ? Math.min(100, Math.trunc(input.limit))
      : 50;

  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  const url = `${WEBMASTER_URL}/user/${user.userId}/hosts/${encodeURIComponent(input.hostId)}/links/external/samples?${params.toString()}`;
  const response = await apiJson<{
    count?: unknown;
    links?: Array<{
      source_url?: unknown;
      destination_url?: unknown;
      discovery_date?: unknown;
      source_last_access_date?: unknown;
    }>;
  }>(input.fetchImpl, url, { headers: auth("OAuth", input.token) });
  if (!response.ok) return fail("webmaster", summary, response.error);

  const links: WebmasterLink[] = (response.json?.links ?? [])
    .map((link) => ({
      sourceUrl: String(link?.source_url ?? ""),
      targetUrl: String(link?.destination_url ?? ""),
      discoveryDate:
        typeof link?.discovery_date === "string" ? link.discovery_date.slice(0, 10) : "",
      lastAccessDate:
        typeof link?.source_last_access_date === "string"
          ? link.source_last_access_date.slice(0, 10)
          : null,
    }))
    .filter((link) => link.sourceUrl && link.targetUrl);

  const count = num(response.json?.count);
  return safeIntegrationResult({
    ok: true,
    kind: "webmaster",
    summary: `Яндекс.Вебмастер ${input.hostId}: ${links.length} внешних ссылок${count !== null ? ` (всего ${count})` : ""}`,
    data: { hostId: input.hostId, offset, total: count, links },
  });
}

// --- GAP-04: справочник регионов хоста ---

export interface WebmasterRegionsInput {
  token: string;
  hostId: string;
  fetchImpl?: FetchLike;
}

/**
 * GET /v4/user/{user-id}/hosts/{host-id}/pro/regions — регионы, по которым для
 * хоста доступна выгрузка данных. Это ближайший к «region binding» сигнал в
 * API v4: `/regions/` отсутствует (404), а в `GET /hosts/{host-id}` поля
 * региона нет. Эндпоинт PRO: без расширенного доступа отвечает 403
 * LIMITS_EXCEEDED — это честный отказ, а не пустой список.
 */
export async function webmasterRegions(input: WebmasterRegionsInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Вебмастер ${input.hostId}: справочник регионов`;
  const user = await webmasterUserId(input.fetchImpl, input.token);
  if (!user.ok) return fail("webmaster", summary, user.error);

  const response = await apiJson<{ regions?: Array<{ id?: unknown; name?: unknown }> }>(
    input.fetchImpl,
    `${WEBMASTER_URL}/user/${user.userId}/hosts/${encodeURIComponent(input.hostId)}/pro/regions`,
    { headers: { ...auth("OAuth", input.token), Accept: "application/json" } },
  );
  if (!response.ok) {
    // apiJson кладёт тело ответа в error; PRO-отказ различим по коду/403.
    if (/LIMITS_EXCEEDED/i.test(response.error) || /\bHTTP 403\b/.test(response.error)) {
      return fail("webmaster", summary, "PRO-доступ к справочнику регионов недоступен (LIMITS_EXCEEDED)");
    }
    return fail("webmaster", summary, response.error);
  }

  const regions = (response.json?.regions ?? [])
    .map((region) => ({ id: num(region?.id) ?? 0, name: String(region?.name ?? "") }))
    .filter((region) => region.id > 0 && region.name.length > 0);

  return safeIntegrationResult({
    ok: true,
    kind: "webmaster",
    summary: `Яндекс.Вебмастер ${input.hostId}: регионов ${regions.length}`,
    data: { regions },
  });
}

// --- Яндекс.Метрика (OAuth-токен) ---

interface MetrikaRow {
  dimensions?: unknown[];
  metrics?: unknown[];
}

type MetrikaDimension = { id?: unknown; name?: unknown };

/** Метрика возвращает totals как [visits, users, pageviews, ...] либо в data[0].metrics. */
function metrikaTotals(json: { totals?: unknown; data?: MetrikaRow[] }): number[] {
  if (Array.isArray(json.totals)) {
    const firstRow = json.totals[0];
    if (Array.isArray(firstRow)) return firstRow as number[];
  }
  const metrics = json.data?.[0]?.metrics;
  if (Array.isArray(metrics)) return metrics as number[];
  return [];
}

export interface MetrikaSummaryInput {
  token: string;
  counterId: string;
  startDate: string;
  endDate: string;
  fetchImpl?: FetchLike;
}

export async function metrikaSummary(input: MetrikaSummaryInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const params = new URLSearchParams({
    ids: input.counterId,
    metrics: "ym:s:visits,ym:s:users,ym:s:pageviews",
    date1: input.startDate,
    date2: input.endDate,
    accuracy: "full",
  });
  const response = await apiJson<{ totals?: unknown; data?: MetrikaRow[] }>(
    input.fetchImpl,
    `${METRIKA_URL}?${params.toString()}`,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("metrika", summary, response.error);

  const totals = metrikaTotals(response.json);
  const data: MetrikaTotals = {
    counterId: input.counterId,
    startDate: input.startDate,
    endDate: input.endDate,
    visits: num(totals[0]) ?? 0,
    users: num(totals[1]) ?? 0,
    pageviews: num(totals[2]) ?? 0,
  };

  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `Яндекс.Метрика ${input.counterId}: визиты ${data.visits}, пользователи ${data.users}, просмотры ${data.pageviews}`,
    data,
  });
}

export interface MetrikaDailyRow {
  date: string;
  sessions: number;
  users: number;
  pageviews: number;
}

/** Дневные срезы Метрики: dimension `ym:s:date`, без выдуманных нулей. */
export async function metrikaDaily(input: MetrikaSummaryInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: дневные срезы ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const params = new URLSearchParams({
    ids: input.counterId,
    metrics: "ym:s:visits,ym:s:users,ym:s:pageviews",
    dimensions: "ym:s:date",
    date1: input.startDate,
    date2: input.endDate,
    accuracy: "full",
    sort: "ym:s:date",
    limit: "400",
  });
  const response = await apiJson<{ data?: MetrikaRow[] }>(
    input.fetchImpl,
    `${METRIKA_URL}?${params.toString()}`,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("metrika", summary, response.error);

  const rows: MetrikaDailyRow[] = [];
  for (const row of response.json.data ?? []) {
    const dimension = row.dimensions?.[0] as { id?: unknown; name?: unknown } | undefined;
    const rawDate = dimension?.name ?? dimension?.id;
    const date = typeof rawDate === "string" ? rawDate : null;
    if (!date) continue;
    const metrics = row.metrics ?? [];
    rows.push({
      date,
      sessions: num(metrics[0]) ?? 0,
      users: num(metrics[1]) ?? 0,
      pageviews: num(metrics[2]) ?? 0,
    });
  }
  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `${summary}: получено дней ${rows.length}`,
    data: rows,
  });
}

export interface MetrikaSourcesInput {
  token: string;
  counterId: string;
  startDate: string;
  endDate: string;
  fetchImpl?: FetchLike;
}

export async function metrikaTrafficSources(input: MetrikaSourcesInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: источники трафика ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const params = new URLSearchParams({
    ids: input.counterId,
    metrics: "ym:s:visits,ym:s:users,ym:s:pageviews",
    dimensions: "ym:s:trafficSource",
    date1: input.startDate,
    date2: input.endDate,
    accuracy: "full",
    sort: "-ym:s:visits",
    limit: "50",
  });
  const response = await apiJson<{ data?: MetrikaRow[] }>(
    input.fetchImpl,
    `${METRIKA_URL}?${params.toString()}`,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("metrika", summary, response.error);

  const rows = Array.isArray(response.json?.data) ? response.json.data : [];
  const sources: MetrikaSourceRow[] = rows.map((row) => {
    const dims = (Array.isArray(row.dimensions) ? row.dimensions : []) as MetrikaDimension[];
    const mets = Array.isArray(row.metrics) ? row.metrics : [];
    return {
      source: String(dims[0]?.name ?? dims[0] ?? "неизвестно"),
      visits: num(mets[0]) ?? 0,
      users: num(mets[1]) ?? 0,
      pageviews: num(mets[2]) ?? 0,
    };
  });

  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `Яндекс.Метрика ${input.counterId}: источники трафика, ${sources.length} каналов`,
    data: { counterId: input.counterId, startDate: input.startDate, endDate: input.endDate, sources },
  });
}

export interface MetrikaRefererRow {
  /** URL страницы-источника из `ym:s:referer`. */
  referer: string;
  visits: number;
  users: number;
}

/**
 * Страницы-источники визитов (`ym:s:referer`): из них считается трафик из
 * ИИ-ассистентов по домену. Без данных Метрика отвечает пустым списком, а не
 * нулями по источникам.
 */
export async function metrikaReferrers(
  input: MetrikaSummaryInput & { limit?: number },
): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: referer-источники ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const params = new URLSearchParams({
    ids: input.counterId,
    metrics: "ym:s:visits,ym:s:users",
    dimensions: "ym:s:referer",
    date1: input.startDate,
    date2: input.endDate,
    accuracy: "full",
    sort: "-ym:s:visits",
    limit: String(Math.min(Math.max(input.limit ?? 1_000, 1), 10_000)),
  });
  const response = await apiJson<{ data?: MetrikaRow[] }>(
    input.fetchImpl,
    `${METRIKA_URL}?${params.toString()}`,
    { headers: auth("OAuth", input.token) },
  );
  if (!response.ok) return fail("metrika", summary, response.error);

  const rows: MetrikaRefererRow[] = [];
  for (const row of response.json.data ?? []) {
    const dimension = row.dimensions?.[0] as MetrikaDimension | undefined;
    const referer = typeof dimension?.name === "string"
      ? dimension.name
      : typeof dimension?.id === "string"
        ? dimension.id
        : null;
    if (!referer) continue;
    const metrics = row.metrics ?? [];
    rows.push({
      referer,
      visits: num(metrics[0]) ?? 0,
      users: num(metrics[1]) ?? 0,
    });
  }
  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `${summary}: источников ${rows.length}`,
    data: rows,
  });
}

export interface MetrikaGoalsInput {
  token: string;
  counterId: string;
  startDate: string;
  endDate: string;
  /** Если задан — только эти goal id (счётчик может быть общим для нескольких проектов). */
  goalIds?: string[];
  fetchImpl?: FetchLike;
}

export async function metrikaGoals(input: MetrikaGoalsInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: цели и конверсии ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const definitionsResponse = await apiJson<{ goals?: Array<{ id?: unknown; name?: unknown }> }>(
    input.fetchImpl,
    `${METRIKA_MANAGEMENT_URL}/counter/${encodeURIComponent(input.counterId)}/goals`,
    { headers: auth("OAuth", input.token) },
  );
  if (!definitionsResponse.ok) return fail("metrika", summary, definitionsResponse.error);
  let definitions = (definitionsResponse.json.goals ?? [])
    .map((goal) => ({ id: String(goal.id ?? ""), name: String(goal.name ?? "Цель без названия") }))
    .filter((goal) => /^\d+$/.test(goal.id));
  if (input.goalIds && input.goalIds.length > 0) {
    const wanted = new Set(input.goalIds.map(String));
    definitions = definitions.filter((goal) => wanted.has(goal.id));
  }
  definitions = definitions.slice(0, 50);
  if (definitions.length === 0) {
    return safeIntegrationResult({
      ok: true,
      kind: "metrika",
      summary: `${summary}: целей нет`,
      data: { counterId: input.counterId, startDate: input.startDate, endDate: input.endDate, goals: [] },
    });
  }

  const goals: MetrikaGoalRow[] = [];
  for (let offset = 0; offset < definitions.length; offset += 10) {
    const batch = definitions.slice(offset, offset + 10);
    const params = new URLSearchParams({
      ids: input.counterId,
      metrics: batch.flatMap((goal) => [
        `ym:s:goal${goal.id}visits`,
        `ym:s:goal${goal.id}conversionRate`,
      ]).join(","),
      date1: input.startDate,
      date2: input.endDate,
      accuracy: "full",
    });
    const response = await apiJson<{ totals?: unknown; data?: MetrikaRow[] }>(
      input.fetchImpl,
      `${METRIKA_URL}?${params.toString()}`,
      { headers: auth("OAuth", input.token) },
    );
    if (!response.ok) return fail("metrika", summary, response.error);

    const totals = metrikaTotals(response.json);
    goals.push(...batch.map((goal, index) => ({
      goalId: goal.id,
      goalName: goal.name,
      visits: num(totals[index * 2]) ?? 0,
      conversionRate: round(num(totals[index * 2 + 1]) ?? 0, 2),
    })));
  }
  goals.sort((left, right) => right.visits - left.visits || left.goalId.localeCompare(right.goalId));

  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `Яндекс.Метрика ${input.counterId}: цели, ${goals.length} целей`,
    data: { counterId: input.counterId, startDate: input.startDate, endDate: input.endDate, goals },
  });
}

export interface MetrikaComparePeriodsInput {
  token: string;
  counterId: string;
  date1From: string;
  date1To: string;
  date2From: string;
  date2To: string;
  fetchImpl?: FetchLike;
}

export async function metrikaComparePeriods(input: MetrikaComparePeriodsInput): Promise<IntegrationResult> {
  const summary = `Яндекс.Метрика ${input.counterId}: сравнение периодов`;
  const invalidDate =
    dateError(input.date1From) ?? dateError(input.date1To) ?? dateError(input.date2From) ?? dateError(input.date2To);
  if (invalidDate) return fail("metrika", summary, invalidDate);

  const fetchPeriod = async (date1: string, date2: string): Promise<MetrikaPeriod> => {
    const params = new URLSearchParams({
      ids: input.counterId,
      metrics: "ym:s:visits,ym:s:users,ym:s:pageviews,ym:s:bounceRate",
      date1,
      date2,
      accuracy: "full",
    });
    const response = await apiJson<{ totals?: unknown; data?: MetrikaRow[] }>(
      input.fetchImpl,
      `${METRIKA_URL}?${params.toString()}`,
      { headers: auth("OAuth", input.token) },
    );
    const totals = response.ok ? metrikaTotals(response.json) : [];
    return {
      from: date1,
      to: date2,
      visits: num(totals[0]) ?? 0,
      users: num(totals[1]) ?? 0,
      pageviews: num(totals[2]) ?? 0,
      bounceRate: round(num(totals[3]) ?? 0, 2),
    };
  };

  const p1 = await fetchPeriod(input.date1From, input.date1To);
  const p2 = await fetchPeriod(input.date2From, input.date2To);

  const changeVisits = p2.visits - p1.visits;
  const changeVisitsPct = p1.visits > 0 ? round((changeVisits / p1.visits) * 100, 1) : null;
  const changeUsers = p2.users - p1.users;
  const changeUsersPct = p1.users > 0 ? round((changeUsers / p1.users) * 100, 1) : null;
  const changePageviews = p2.pageviews - p1.pageviews;
  const changePageviewsPct = p1.pageviews > 0 ? round((changePageviews / p1.pageviews) * 100, 1) : null;

  const change: MetrikaChange = {
    visits: changeVisits,
    visitsPct: changeVisitsPct,
    users: changeUsers,
    usersPct: changeUsersPct,
    pageviews: changePageviews,
    pageviewsPct: changePageviewsPct,
  };

  return safeIntegrationResult({
    ok: true,
    kind: "metrika",
    summary: `Яндекс.Метрика ${input.counterId}: сравнение периодов`,
    data: { counterId: input.counterId, period1: p1, period2: p2, change },
  });
}

// --- Яндекс.Вордстат (Search API v2, ключ Yandex Cloud) ---

export interface WordstatFrequencyInput {
  apiKey: string;
  folderId: string;
  phrases: string[];
  region?: number | string;
  fetchImpl?: FetchLike;
}

export async function wordstatFrequency(input: WordstatFrequencyInput): Promise<IntegrationResult> {
  if (!input.apiKey) {
    return fail("wordstat", "Яндекс.Вордстат: частотность фраз", "Нужен API-ключ Yandex Cloud (Search API): передайте apiKey");
  }
  if (!input.folderId) {
    return fail("wordstat", "Яндекс.Вордстат: частотность фраз", "Нужен идентификатор каталога Yandex Cloud: передайте folderId");
  }
  if (!input.phrases || !Array.isArray(input.phrases) || input.phrases.length === 0) {
    return fail("wordstat", "Яндекс.Вордстат: частотность фраз", "Укажите хотя бы одну фразу");
  }

  const summary = `Яндекс.Вордстат: частотность ${input.phrases.length} фраз`;
  const body = JSON.stringify({
    phrases: input.phrases,
    ...(input.region !== undefined ? { region: input.region } : {}),
  });

  const response = await apiJson<{ phrases?: Array<{ phrase?: unknown; query?: unknown; frequency?: unknown; total?: unknown; count?: unknown; region?: unknown }>; results?: unknown[] }>(
    input.fetchImpl,
    WORDSTAT_URL,
    {
      method: "POST",
      headers: {
        ...auth("Api-Key", input.apiKey),
        "Content-Type": "application/json",
        "x-folder-id": input.folderId,
      },
      body,
    },
  );
  if (!response.ok) return fail("wordstat", summary, response.error);

  interface WordstatPhraseRaw {
    phrase?: unknown;
    query?: unknown;
    frequency?: unknown;
    total?: unknown;
    count?: unknown;
    region?: unknown;
  }
  const raw: WordstatPhraseRaw[] = Array.isArray(response.json?.phrases)
    ? (response.json.phrases as WordstatPhraseRaw[])
    : Array.isArray(response.json?.results)
      ? (response.json.results as WordstatPhraseRaw[])
      : [];
  const phrases: WordstatPhrase[] = raw.map((p) => ({
    phrase: String(p?.phrase ?? p?.query ?? ""),
    frequency: num(p?.frequency ?? p?.total ?? p?.count) ?? 0,
    region: p?.region ?? null,
  }));

  return safeIntegrationResult({
    ok: true,
    kind: "wordstat",
    summary: `Яндекс.Вордстат: получено ${phrases.length} фраз`,
    data: { phrases },
  });
}
