import { apiJson, type FetchLike } from "./http";

/**
 * Индексация (§10.6, §10.7): GSC URL Inspection, Вебмастер «Переобход», IndexNow.
 *
 * Слой только транспорт + разбор ответа: решения «можно/нельзя», квоты и запись
 * в БД — в worker-обработчике. Все запросы идут через `fetchImpl`, поэтому тесты
 * не ходят в сеть, а SSRF-контроль остаётся на уровне вызывающего.
 *
 * Честность: любой неожиданный/неполный ответ даёт `unknown`, а не «проиндексировано».
 * Google Indexing API здесь отсутствует осознанно: он разрешён только для
 * jobPosting/livestream (§10.6, §28.20).
 */

export type IndexCheckSource = "gsc_inspection" | "webmaster" | "serp_site";
export type IndexStatus = "indexed" | "not_indexed" | "unknown";

export interface IndexInspection {
  status: IndexStatus;
  /** Пояснение провайдера (verdict/coverageState) без пересказа «на глаз». */
  detail: string | null;
}

export type InspectionOutcome =
  | { ok: true; inspection: IndexInspection }
  | { ok: false; error: string };

export const GSC_INSPECT_URL = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
export const WEBMASTER_API_BASE = "https://api.webmaster.yandex.net/v4";
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";

/** Вердикты GSC, которые означают «страница в индексе». */
const GSC_INDEXED = new Set(["PASS"]);
/** Вердикты GSC, которые означают «страницы в индексе нет». */
const GSC_NOT_INDEXED = new Set(["FAIL"]);

interface GscInspectJson {
  inspectionResult?: {
    indexStatusResult?: {
      verdict?: unknown;
      coverageState?: unknown;
      indexingState?: unknown;
      robotsTxtState?: unknown;
    };
  };
}

export interface GscInspectionOptions {
  accessToken: string;
  /** Property в терминах GSC: `sc-domain:example.com` или `https://example.com/`. */
  siteUrl: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
}

/**
 * GSC URL Inspection: авторитетная проверка своего URL (§10.7).
 * Требует OAuth-токен и property; без них вызывающий обязан отказать `no_rights`.
 */
export async function inspectGscUrl(
  url: string,
  options: GscInspectionOptions,
): Promise<InspectionOutcome> {
  const endpoint = options.endpoint ?? GSC_INSPECT_URL;
  const outcome = await apiJson<GscInspectJson>(options.fetchImpl, endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ inspectionUrl: url, siteUrl: options.siteUrl }),
  });
  if (!outcome.ok) return { ok: false, error: outcome.error };

  const result = outcome.json.inspectionResult?.indexStatusResult;
  if (!result) {
    return { ok: true, inspection: { status: "unknown", detail: "GSC не вернул indexStatusResult" } };
  }
  const verdict = typeof result.verdict === "string" ? result.verdict : "";
  const coverage = typeof result.coverageState === "string" ? result.coverageState : null;
  const indexingState = typeof result.indexingState === "string" ? result.indexingState : null;
  const detail = [verdict || null, coverage, indexingState].filter(Boolean).join(" / ") || null;

  if (GSC_INDEXED.has(verdict)) return { ok: true, inspection: { status: "indexed", detail } };
  if (GSC_NOT_INDEXED.has(verdict)) {
    return { ok: true, inspection: { status: "not_indexed", detail } };
  }
  // NEUTRAL/PARTIAL/пустой verdict — не доказательство ни в одну сторону.
  return { ok: true, inspection: { status: "unknown", detail } };
}

export type RecrawlOutcome =
  | { ok: true; taskId: string | null; quotaRemainder: number | null; dailyQuota: number | null }
  | { ok: false; status: number | null; error: string };

interface RecrawlJson {
  task_id?: unknown;
  quota_remainder?: unknown;
  daily_quota?: unknown;
}

export interface WebmasterRecrawlOptions {
  accessToken: string;
  userId: string;
  hostId: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
}

/**
 * Вебмастер API v4 «Переобход страниц» (§10.3, §10.7).
 *
 * API отдаёт только агрегаты индексирования, статуса конкретного URL в нём нет —
 * поэтому проверка источником `webmaster` возвращает `unknown` (см. обработчик),
 * а этот вызов используется для отправки на переобход.
 */
export async function requestWebmasterRecrawl(
  url: string,
  options: WebmasterRecrawlOptions,
): Promise<RecrawlOutcome> {
  const base = (options.endpoint ?? WEBMASTER_API_BASE).replace(/\/+$/, "");
  const endpoint = `${base}/user/${encodeURIComponent(options.userId)}/hosts/${encodeURIComponent(
    options.hostId,
  )}/indexing/recrawl`;
  const outcome = await apiJson<RecrawlJson>(options.fetchImpl, endpoint, {
    method: "POST",
    headers: {
      authorization: `OAuth ${options.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ url }),
  });
  if (!outcome.ok) return { ok: false, status: null, error: outcome.error };

  const json = outcome.json;
  return {
    ok: true,
    taskId: typeof json.task_id === "string" ? json.task_id : null,
    quotaRemainder: typeof json.quota_remainder === "number" ? json.quota_remainder : null,
    dailyQuota: typeof json.daily_quota === "number" ? json.daily_quota : null,
  };
}

export type IndexNowOutcome =
  | { ok: true; status: number; detail: string }
  | { ok: false; status: number | null; error: string };

export interface IndexNowOptions {
  key: string;
  /** Публичный URL ключа; по умолчанию `https://<host>/<key>.txt`. */
  keyLocation?: string;
  fetchImpl?: FetchLike;
  endpoint?: string;
}

/** Коды IndexNow (§10.6): 200/202 — принято, 422 — ключ/хост не совпали. */
function indexNowError(status: number): string {
  switch (status) {
    case 400:
      return "IndexNow: неверный формат запроса";
    case 403:
      return "IndexNow: ключ недействителен (403)";
    case 422:
      return "IndexNow: URL не принадлежат хосту или ключ не совпал с key-файлом (422)";
    case 429:
      return "IndexNow: превышен лимит запросов (429)";
    default:
      return `IndexNow: HTTP ${status}`;
  }
}

/**
 * Отправка пачки URL в IndexNow. Хост один: IndexNow не принимает URL разных
 * доменов в одном запросе — разбиение по хостам делает вызывающий.
 */
export async function submitIndexNow(
  host: string,
  urls: readonly string[],
  options: IndexNowOptions,
): Promise<IndexNowOutcome> {
  if (urls.length === 0) return { ok: true, status: 200, detail: "пустая пачка" };
  const endpoint = options.endpoint ?? INDEXNOW_ENDPOINT;
  const keyLocation = options.keyLocation ?? `https://${host}/${options.key}.txt`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const doFetch: FetchLike = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key: options.key, keyLocation, urlList: [...urls] }),
      signal: controller.signal,
    });
    if (response.status === 200 || response.status === 202) {
      return { ok: true, status: response.status, detail: `IndexNow принял ${urls.length} URL` };
    }
    return { ok: false, status: response.status, error: indexNowError(response.status) };
  } catch (error) {
    const aborted = (error as { name?: string })?.name === "AbortError";
    return {
      ok: false,
      status: null,
      error: aborted
        ? "IndexNow: превышен таймаут 15 с"
        : error instanceof Error
          ? `IndexNow: сетевая ошибка ${error.message}`
          : "IndexNow: сетевая ошибка",
    };
  } finally {
    clearTimeout(timer);
  }
}

export type KeyFileOutcome =
  | { ok: true; keyLocation: string }
  | { ok: false; keyLocation: string; error: string };

/**
 * Проверка key-файла IndexNow (§10.6): ключ должен лежать на целевом домене.
 * Без этого отправка запрещена — «IndexNow без key на домене» нельзя (§28.20).
 */
export async function verifyIndexNowKeyFile(
  host: string,
  key: string,
  options: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<KeyFileOutcome> {
  const keyLocation = `https://${host}/${key}.txt`;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch: FetchLike = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const response = await doFetch(keyLocation, { method: "GET", signal: controller.signal });
    if (!response.ok) {
      return { ok: false, keyLocation, error: `key-файл недоступен: HTTP ${response.status}` };
    }
    const body = (await response.text()).trim();
    if (body !== key.trim()) {
      return { ok: false, keyLocation, error: "key-файл найден, но содержимое не совпало с ключом" };
    }
    return { ok: true, keyLocation };
  } catch (error) {
    const aborted = (error as { name?: string })?.name === "AbortError";
    return {
      ok: false,
      keyLocation,
      error: aborted
        ? `key-файл: превышен таймаут ${timeoutMs / 1000} с`
        : error instanceof Error
          ? `key-файл: сетевая ошибка ${error.message}`
          : "key-файл: сетевая ошибка",
    };
  } finally {
    clearTimeout(timer);
  }
}
