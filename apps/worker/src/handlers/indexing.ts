import { JobError, normalizeHostname, normalizeUrl, registrableDomain, urlDedupKey } from "@seo/shared";
import type { FetchLike, IndexCheckSource, IndexStatus } from "@seo/integrations";
import {
  createGoogleAccessTokenProvider,
  inspectGscUrl,
  isGoogleHttpUnauthorized,
  requestWebmasterRecrawl,
  submitIndexNow,
  verifyIndexNowKeyFile,
  type GoogleAccessTokenProvider,
} from "@seo/integrations";
import type { IndexCheckRecord } from "@seo/db";
import { mapWithConcurrency } from "./concurrency";
import { withSerpBrowser } from "./serp-browser";
import { collectSerpTarget, type SerpHandlerOptions, type SerpTarget } from "./serp-core";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-05 «Индексация: проверка и отправка» (§10.6, §10.7).
 *
 * Проверка:
 *  - `gsc_inspection` — GSC URL Inspection, авторитетно, только свой сайт;
 *  - `webmaster` — Вебмастер API v4 не отдаёт статус конкретного URL, поэтому
 *    честный результат — `unknown` с пояснением, а не выдуманный статус;
 *  - `serp_site` — `site:<url>` в выдаче с пометкой `approximate`. Найденный URL
 *    доказывает индексацию, отсутствие — нет: `not_indexed` из SERP не выводится.
 *
 * Отправка:
 *  - `indexnow` — только при рабочем key-файле на целевом домене (§10.6);
 *  - `webmaster` — переобход страниц, квота провайдера проверяется до отправки;
 *  - `gsc` — честный отказ: Google Indexing API разрешён только для
 *    jobPosting/livestream (§28.20), обычные URL идут через sitemap+GSC.
 *
 * Чужой домен при API-источнике не проверяется молча через платный SERP: это была
 * бы трата кредитов без сметы. Возвращается `no_rights` с подсказкой про `serp_site`.
 */

export const INDEX_LIMITS = {
  /** §F-T2-05: до 10 000 URL на прогон. */
  maxUrls: 10_000,
  /** Батч запросов к API (GSC/Вебмастер): 1 запрос = 1 URL, но пачка ограничена. */
  apiBatchSize: 100,
  /** IndexNow принимает до 10 000 URL в одном POST. */
  indexNowBatchSize: 10_000,
  /** Суточная квота переобхода Вебмастера — проверяется до отправки. */
  webmasterDailyQuota: 300,
  /** Потолок SERP-запросов на один прогон проверки. */
  maxSerpQueries: 1_000,
  /** Параллельные запросы к API. */
  concurrency: 4,
} as const;

export type IndexCheckChannel = "indexnow" | "webmaster" | "gsc";

export interface IndexCheckRowReport {
  url: string;
  host: string;
  source: IndexCheckSource;
  status: IndexStatus;
  /** true — оценка через SERP, а не подтверждение провайдером. */
  approximate: boolean;
  detail: string | null;
  error: string | null;
}

export interface IndexCheckReport {
  checkedAt: string;
  source: IndexCheckSource;
  urlCount: number;
  indexed: number;
  notIndexed: number;
  unknown: number;
  approximate: boolean;
  rows: IndexCheckRowReport[];
  notes: string[];
  /** Записано ли в `index_checks` (для отчётности). */
  persisted: number;
}

export interface IndexSubmitRowReport {
  url: string;
  host: string;
  status: "submitted" | "refused" | "failed";
  detail: string | null;
}

export interface IndexSubmitReport {
  checkedAt: string;
  channel: IndexCheckChannel;
  urlCount: number;
  submitted: number;
  refused: number;
  failed: number;
  batches: number;
  keyLocation: string | null;
  rows: IndexSubmitRowReport[];
  notes: string[];
}

export interface IndexingHandlerOptions {
  /** Транспорт IndexNow/key-файла (тесты подменяют). */
  fetchImpl?: FetchLike;
  /** Загрузчик для SERP-проверки не нужен, но нужен для key-файла в тестах. */
  gsc?: { accessToken?: string; siteUrl?: string; endpoint?: string };
  /** GSC-провайдер процесса (кэш + refresh); без него используется gsc.accessToken. */
  gscTokenProvider?: GoogleAccessTokenProvider;
  webmaster?: {
    accessToken?: string;
    userId?: string;
    hostId?: string;
    endpoint?: string;
    dailyQuota?: number;
  };
  indexNow?: { key?: string; endpoint?: string };
  serp?: SerpHandlerOptions;
  now?: () => Date;
  maxUrls?: number;
  /** Инъекция для проверки key-файла без сети (иначе реальный fetch). */
  keyFileCheck?: (host: string, key: string) => Promise<{ ok: boolean; keyLocation: string; error?: string }>;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export interface PreparedUrls {
  valid: string[];
  invalid: Array<{ raw: string; reason: string }>;
}

/** Нормализация списка URL: без фрагмента, http(s), дедуп по `urlDedupKey`. */
export function prepareIndexUrls(raw: unknown, maxUrls: number): PreparedUrls {
  const list = Array.isArray(raw)
    ? raw.filter((value): value is string => typeof value === "string")
    : [];
  const valid: string[] = [];
  const invalid: Array<{ raw: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const value of list) {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      invalid.push({ raw: value, reason: "пустая строка" });
      continue;
    }
    if (!isHttpUrl(trimmed)) {
      invalid.push({ raw: trimmed, reason: "нужен http(s)-URL" });
      continue;
    }
    if (valid.length >= maxUrls) {
      invalid.push({ raw: trimmed, reason: `лимит ${maxUrls} URL на прогон` });
      continue;
    }
    const url = new URL(trimmed);
    url.hash = "";
    // Для индексации utm-метки бессмысленны: храним нормализованный URL.
    const normalized = normalizeUrl(url.toString());
    const key = urlDedupKey(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(normalized);
  }

  return { valid, invalid };
}

function hostOf(url: string): string {
  return normalizeHostname(new URL(url).hostname);
}

/** Свой ли URL: сравниваем registrable domain с доменом проекта (§10.7). */
export function isOwnUrl(url: string, projectDomain: string | null): boolean {
  if (!projectDomain) return false;
  const ours = registrableDomain(projectDomain) ?? projectDomain.toLowerCase();
  const theirs = registrableDomain(hostOf(url)) ?? hostOf(url);
  return ours === theirs;
}

function gscSiteUrl(projectDomain: string | null): string | null {
  if (!projectDomain) return null;
  const domain = registrableDomain(projectDomain) ?? projectDomain.toLowerCase();
  return `sc-domain:${domain}`;
}

/**
 * Проверка одного URL через GSC. Отдельная функция, чтобы батчи и тесты не
 * дублировали разбор ответа.
 */
export async function checkGscUrl(
  url: string,
  options: { accessToken: string; siteUrl: string; fetchImpl?: FetchLike; endpoint?: string },
): Promise<{ status: IndexStatus; detail: string | null; error: string | null }> {
  const outcome = await inspectGscUrl(url, options);
  if (!outcome.ok) return { status: "unknown", detail: null, error: outcome.error };
  return { status: outcome.inspection.status, detail: outcome.inspection.detail, error: null };
}

/** `site:<url>` — приблизительная проверка для чужого/своего сайта без прав API. */
export async function checkViaSerpSite(
  ctx: JobContext,
  store: DomainStore,
  url: string,
  options: SerpHandlerOptions,
): Promise<{ status: IndexStatus; detail: string | null; error: string | null; provider: string }> {
  const target: SerpTarget = {
    query: `site:${url}`,
    engine: "yandex",
    region: "213",
    device: "desktop",
    depth: 50,
    domain: null,
    projectId: null,
  };
  const report = await collectSerpTarget(ctx, store, target, options);
  if (report.status === "unavailable") {
    return { status: "unknown", detail: null, error: report.error, provider: report.provider };
  }

  const wanted = urlDedupKey(url);
  const wantedHost = hostOf(url);
  const wantedPath = new URL(url).pathname.replace(/\/+$/, "");
  const hit = report.organic.find((row) => {
    if (urlDedupKey(row.url) === wanted) return true;
    try {
      const candidate = new URL(row.url);
      if (normalizeHostname(candidate.hostname) !== wantedHost) return false;
      return candidate.pathname.replace(/\/+$/, "") === wantedPath;
    } catch {
      return false;
    }
  });

  if (hit) {
    return {
      status: "indexed",
      detail: `site: — позиция ${hit.position}`,
      error: null,
      provider: report.provider,
    };
  }
  // Отсутствие в site: не доказывает, что страницы нет в индексе.
  return {
    status: "unknown",
    detail: "в site:-выдаче не найдено; это не доказывает отсутствие в индексе",
    error: null,
    provider: report.provider,
  };
}

function reportCounts(rows: readonly IndexCheckRowReport[]): {
  indexed: number;
  notIndexed: number;
  unknown: number;
} {
  return {
    indexed: rows.filter((row) => row.status === "indexed").length,
    notIndexed: rows.filter((row) => row.status === "not_indexed").length,
    unknown: rows.filter((row) => row.status === "unknown").length,
  };
}

async function runIndexCheck(
  ctx: JobContext,
  store: DomainStore,
  options: IndexingHandlerOptions,
  input: { projectId: string; source: IndexCheckSource; urls: PreparedUrls },
): Promise<IndexCheckReport> {
  const { projectId, source } = input;
  const maxUrls = options.maxUrls ?? INDEX_LIMITS.maxUrls;
  const projectDomain = await store.getProjectDomain(projectId);
  const rows: IndexCheckRowReport[] = [];
  const notes: string[] = [];

  for (const bad of input.urls.invalid) {
    rows.push({
      url: bad.raw,
      host: "-",
      source,
      status: "unknown",
      approximate: false,
      detail: null,
      error: `validation: ${bad.reason}`,
    });
  }

  const urls = input.urls.valid.slice(0, maxUrls);
  const own = urls.filter((url) => isOwnUrl(url, projectDomain));
  const foreign = urls.filter((url) => !isOwnUrl(url, projectDomain));

  if (source === "gsc_inspection" || source === "webmaster") {
    for (const url of foreign) {
      rows.push({
        url,
        host: hostOf(url),
        source,
        status: "unknown",
        approximate: false,
        detail: null,
        error:
          "no_rights: API доступен только для своего домена — для чужого используйте source=serp_site",
      });
    }
  }

  if (source === "gsc_inspection") {
    const siteUrl = options.gsc?.siteUrl ?? ctx.env.GSC_SITE_URL ?? gscSiteUrl(projectDomain);
    const provider = options.gscTokenProvider
      ?? createGoogleAccessTokenProvider({
        ...(options.gsc?.accessToken ? { accessToken: options.gsc.accessToken } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    if (!provider.configured || !siteUrl) {
      throw new JobError(
        "no_rights",
        "index_check: нет OAuth-токена GSC или property — подключите интеграцию или используйте source=serp_site",
      );
    }
    const probe = await provider.getToken();
    if (!probe.ok) {
      throw new JobError(
        "no_rights",
        `index_check: не удалось получить токен GSC — ${probe.error}`,
      );
    }
    const batchSize = INDEX_LIMITS.apiBatchSize;
    for (let index = 0; index < own.length; index += batchSize) {
      if (ctx.signal.aborted) throw new JobError("cancelled", "index_check aborted");
      const batch = own.slice(index, index + batchSize);
      const checked = await mapWithConcurrency(
        batch,
        INDEX_LIMITS.concurrency,
        async (url) => {
          const outcome = await provider.run(
            (token) => checkGscUrl(url, {
              accessToken: token,
              siteUrl,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
              ...(options.gsc?.endpoint ? { endpoint: options.gsc.endpoint } : {}),
            }),
            (result) => result.error !== null && isGoogleHttpUnauthorized(result.error),
          );
          const result = outcome.ok
            ? outcome.result
            : { status: "unknown" as const, detail: null, error: `gsc_auth: ${outcome.error}` };
          return {
            url,
            host: hostOf(url),
            source,
            status: result.status,
            approximate: false,
            detail: result.detail,
            error: result.error,
          } satisfies IndexCheckRowReport;
        },
      );
      rows.push(...checked);
    }
  }

  if (source === "webmaster") {
    // Вебмастер API не отдаёт статус конкретного URL (§10.3 — только агрегаты).
    for (const url of own) {
      rows.push({
        url,
        host: hostOf(url),
        source,
        status: "unknown",
        approximate: false,
        detail: null,
        error:
          "webmaster API не отдаёт статус индексации конкретного URL — используйте source=gsc_inspection или serp_site",
      });
    }
    notes.push(
      "Вебмастер API отдаёт агрегаты индексирования, а не статус URL: все строки unknown — это честный результат, а не сбой",
    );
  }

  if (source === "serp_site") {
    const limit = Math.min(maxUrls, INDEX_LIMITS.maxSerpQueries);
    const toCheck = urls.slice(0, limit);
    if (urls.length > limit) {
      notes.push(`SERP-проверка ограничена ${limit} запросами, остальные ${urls.length - limit} не проверены`);
    }
    for (const url of toCheck) {
      if (ctx.signal.aborted) throw new JobError("cancelled", "index_check aborted");
      const result = await checkViaSerpSite(ctx, store, url, options.serp ?? {});
      rows.push({
        url,
        host: hostOf(url),
        source,
        status: result.status,
        approximate: true,
        detail: result.detail,
        error: result.error,
      });
    }
    notes.push(
      "source=serp_site — оценка по site:-выдаче: найденный URL доказывает индексацию, отсутствие — нет",
    );
  }

  const counts = reportCounts(rows);
  const checkedAt = options.now?.() ?? new Date();

  const persisted = await store.saveIndexChecks(
    rows
      .filter((row) => row.host !== "-")
      .map(
        (row): IndexCheckRecord => ({
          projectId,
          url: row.url,
          source: row.source,
          status: row.status,
          checkedAt,
        }),
      ),
  );

  return {
    checkedAt: checkedAt.toISOString(),
    source,
    urlCount: input.urls.valid.length + input.urls.invalid.length,
    ...counts,
    approximate: source === "serp_site",
    rows,
    notes,
    persisted,
  };
}

async function runIndexSubmit(
  ctx: JobContext,
  store: DomainStore,
  options: IndexingHandlerOptions,
  input: { projectId: string; channel: IndexCheckChannel; urls: PreparedUrls; payloadKey: string | null },
): Promise<IndexSubmitReport> {
  const { projectId, channel } = input;
  const maxUrls = options.maxUrls ?? INDEX_LIMITS.maxUrls;
  const projectDomain = await store.getProjectDomain(projectId);
  const rows: IndexSubmitRowReport[] = [];
  const notes: string[] = [];
  let batches = 0;
  let keyLocation: string | null = null;

  for (const bad of input.urls.invalid) {
    rows.push({ url: bad.raw, host: "-", status: "refused", detail: `validation: ${bad.reason}` });
  }

  const urls = input.urls.valid.slice(0, maxUrls);

  if (channel === "gsc") {
    throw new JobError(
      "no_rights",
      "index_submit: Google Indexing API разрешён только для jobPosting/livestream; " +
        "обычные URL отправляются через sitemap и GSC (§10.6, §28.20)",
    );
  }

  const own: string[] = [];
  for (const url of urls) {
    if (!isOwnUrl(url, projectDomain)) {
      rows.push({
        url,
        host: hostOf(url),
        status: "refused",
        detail: "no_rights: отправка на переобход возможна только для своего домена",
      });
      continue;
    }
    own.push(url);
  }

  if (channel === "indexnow") {
    const key = options.indexNow?.key ?? input.payloadKey;
    if (!key) {
      throw new JobError(
        "no_rights",
        "index_submit: нет ключа IndexNow — задайте INDEXNOW_KEY и положите key-файл на домен",
      );
    }

    const hosts = [...new Set(own.map((url) => hostOf(url)))];
    const verified = new Map<string, { ok: boolean; keyLocation: string; error?: string }>();
    for (const host of hosts) {
      const result = options.keyFileCheck
        ? await options.keyFileCheck(host, key)
        : await verifyIndexNowKeyFile(host, key, {
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          });
      verified.set(host, result);
      keyLocation = result.keyLocation;
      if (!result.ok) {
        notes.push(`${host}: ${result.error ?? "key-файл не подтверждён"}`);
      }
    }

    for (const url of own) {
      const host = hostOf(url);
      const check = verified.get(host);
      if (!check?.ok) {
        rows.push({
          url,
          host,
          status: "refused",
          detail: `no_rights: ${check?.error ?? "key-файл не подтверждён"}`,
        });
        continue;
      }
      rows.push({ url, host, status: "submitted", detail: `key-файл: ${check.keyLocation}` });
    }

    const byHost = new Map<string, string[]>();
    for (const row of rows) {
      if (row.status !== "submitted") continue;
      const list = byHost.get(row.host) ?? [];
      list.push(row.url);
      byHost.set(row.host, list);
    }

    for (const [host, list] of byHost) {
      for (let index = 0; index < list.length; index += INDEX_LIMITS.indexNowBatchSize) {
        if (ctx.signal.aborted) throw new JobError("cancelled", "index_submit aborted");
        const batch = list.slice(index, index + INDEX_LIMITS.indexNowBatchSize);
        batches += 1;
        const outcome = await submitIndexNow(host, batch, {
          key,
          ...(options.indexNow?.endpoint ? { endpoint: options.indexNow.endpoint } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        });
        if (!outcome.ok) {
          for (const row of rows) {
            if (row.status !== "submitted" || !batch.includes(row.url)) continue;
            row.status = "failed";
            row.detail = outcome.error;
          }
        }
      }
    }

    if (own.length === 0 && urls.length > 0) {
      notes.push("ни один URL не принадлежит проекту — отправлять нечего");
    }
  }

  if (channel === "webmaster") {
    const token = options.webmaster?.accessToken;
    const userId = options.webmaster?.userId;
    const hostId = options.webmaster?.hostId;
    if (!token || !userId || !hostId) {
      throw new JobError(
        "no_rights",
        "index_submit: нет OAuth-токена Вебмастера или user/host id — подключите интеграцию",
      );
    }
    const quota = options.webmaster?.dailyQuota ?? INDEX_LIMITS.webmasterDailyQuota;
    if (own.length > quota) {
      throw new JobError(
        "provider_budget_exhausted",
        `index_submit: ${own.length} URL больше суточной квоты переобхода Вебмастера (${quota}); ` +
          "сократите список — частичная отправка не делается",
      );
    }

    for (const url of own) {
      if (ctx.signal.aborted) throw new JobError("cancelled", "index_submit aborted");
      batches += 1;
      const outcome = await requestWebmasterRecrawl(url, {
        accessToken: token,
        userId,
        hostId,
        ...(options.webmaster?.endpoint ? { endpoint: options.webmaster.endpoint } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      rows.push(
        outcome.ok
          ? {
              url,
              host: hostOf(url),
              status: "submitted",
              detail: [
                outcome.taskId ? `task_id=${outcome.taskId}` : null,
                outcome.quotaRemainder !== null ? `остаток квоты ${outcome.quotaRemainder}` : null,
              ]
                .filter(Boolean)
                .join(", ") || "переобход запрошен",
            }
          : { url, host: hostOf(url), status: "failed", detail: outcome.error },
      );
    }
    notes.push(`квота переобхода Вебмастера проверена до отправки: ${quota} URL/сутки`);
  }

  const counts = {
    submitted: rows.filter((row) => row.status === "submitted").length,
    refused: rows.filter((row) => row.status === "refused").length,
    failed: rows.filter((row) => row.status === "failed").length,
  };

  return {
    checkedAt: (options.now?.() ?? new Date()).toISOString(),
    channel,
    urlCount: input.urls.valid.length + input.urls.invalid.length,
    ...counts,
    batches,
    keyLocation,
    rows,
    notes,
  };
}

export function createIndexingHandler(
  store: DomainStore,
  options: IndexingHandlerOptions = {},
): JobHandler {
  return {
    id: "indexing",
    kinds: ["index_check", "index_submit"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload, kind } = ctx.job;
      const projectId = payloadString(payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", `${kind}: payload.projectId обязателен`);
      }

      const maxUrls = options.maxUrls ?? INDEX_LIMITS.maxUrls;
      const mode = payloadString(payload, "mode");
      let urls = prepareIndexUrls(payload.urls, maxUrls);
      if (
        urls.valid.length === 0 &&
        urls.invalid.length === 0 &&
        kind === "index_check" &&
        mode === "tracked_urls"
      ) {
        // F-T2-20: сценарий мониторинга проверяет целевые URL проекта, а не
        // список из payload. Нет целей — честный пустой отчёт, не падение шага.
        const targets = await store.listProjectKeywordTargets(projectId);
        urls = prepareIndexUrls(
          targets.map((target) => target.url),
          maxUrls,
        );
        if (urls.valid.length === 0 && urls.invalid.length === 0) {
          const empty: IndexCheckReport = {
            checkedAt: (options.now?.() ?? new Date()).toISOString(),
            source: "webmaster",
            urlCount: 0,
            indexed: 0,
            notIndexed: 0,
            unknown: 0,
            approximate: false,
            rows: [],
            notes: [
              "у проекта нет целевых URL (keyword_targets) — проверять нечего, это не «всё в индексе»",
            ],
            persisted: 0,
          };
          await store.updateRunManifest(ctx.job.runId, { indexCheck: empty });
          ctx.log.warn("index check: у проекта нет целевых URL", { projectId });
          return { completeness: 1 };
        }
      }
      if (urls.valid.length === 0 && urls.invalid.length === 0) {
        throw new JobError("validation", `${kind}: нужен непустой payload.urls`);
      }

      if (kind === "index_check") {
        const rawSource = payloadString(payload, "source") ?? "webmaster";
        const source: IndexCheckSource =
          rawSource === "gsc_inspection" || rawSource === "serp_site" || rawSource === "webmaster"
            ? rawSource
            : "webmaster";
        if (source !== rawSource) {
          throw new JobError("validation", `index_check: неизвестный source=${rawSource}`);
        }
        if (ctx.job.lane === "browser" && source !== "serp_site") {
          throw new JobError(
            "engine_unavailable",
            "index_check: browser-lane доступен только для source=serp_site",
          );
        }
        const serpHandle = ctx.job.lane === "browser"
          ? await withSerpBrowser(ctx, options.serp ?? {})
          : null;
        const effectiveOptions: IndexingHandlerOptions = serpHandle
          ? { ...options, serp: serpHandle.options }
          : options;
        try {
          const report = await runIndexCheck(ctx, store, effectiveOptions, { projectId, source, urls });
          await store.updateRunManifest(ctx.job.runId, { indexCheck: report });
          ctx.log.info("index check finished", {
            source,
            urls: report.urlCount,
            indexed: report.indexed,
            notIndexed: report.notIndexed,
            unknown: report.unknown,
          });
          return { completeness: report.unknown === report.urlCount ? 0.5 : 1 };
        } finally {
          await serpHandle?.close();
        }
      }

      const rawChannel = payloadString(payload, "channel") ?? "indexnow";
      const channel: IndexCheckChannel =
        rawChannel === "indexnow" || rawChannel === "webmaster" || rawChannel === "gsc"
          ? rawChannel
          : "indexnow";
      if (channel !== rawChannel) {
        throw new JobError("validation", `index_submit: неизвестный channel=${rawChannel}`);
      }

      const report = await runIndexSubmit(ctx, store, options, {
        projectId,
        channel,
        urls,
        payloadKey: payloadString(payload, "key"),
      });
      await store.updateRunManifest(ctx.job.runId, { indexSubmit: report });
      ctx.log.info("index submit finished", {
        channel,
        urls: report.urlCount,
        submitted: report.submitted,
        refused: report.refused,
        failed: report.failed,
      });

      if (report.submitted === 0 && report.urlCount > 0) {
        throw new JobError(
          "no_rights",
          `index_submit: ни один URL не принят (${report.refused} отказов, ${report.failed} ошибок)`,
        );
      }
      return { completeness: report.urlCount === 0 ? 0 : report.submitted / report.urlCount };
    },
  };
}

export const INDEXING_INFO = {
  maxUrls: INDEX_LIMITS.maxUrls,
  indexNowBatchSize: INDEX_LIMITS.indexNowBatchSize,
  webmasterDailyQuota: INDEX_LIMITS.webmasterDailyQuota,
  maxSerpQueries: INDEX_LIMITS.maxSerpQueries,
} as const;
