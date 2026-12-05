import { JobError, normalizeHostname, registrableDomain } from "@seo/shared";
import {
  emptyFeatures,
  normalizeFeatures,
  normalizeOrganic,
  selectSerpProvider,
  type SerpCacheMethod,
  type SerpDevice,
  type SerpEngine,
  type SerpFailureReason,
  type SerpFeatures,
  type SerpFixtureMap,
  type SerpOrganicResult,
  type SerpOutcome,
  type SerpRequest,
  type BrowserSerpTransportOptions,
} from "@seo/serp";
import type { CloudSerpOptions } from "@seo/serp";
import type { fetchPage } from "@seo/crawler";
import type { SerpTransport } from "../browser/serp-transport";
import type { DomainStore } from "./store";
import type { JobContext } from "./types";

/**
 * Общее ядро SERP-сбора (§11): цели, провайдер, кэш и unit-отчёт.
 *
 * Вынесено отдельно от обработчиков, чтобы `serp.ts` (позиции/ТОП) и
 * `serp-metrics.ts` (F-T2-03) переиспользовали один сбор без циклических импортов.
 */

export const SERP_LIMITS = {
  maxQueriesPerRun: 1_000,
  cacheTtlMs: 24 * 60 * 60 * 1000,
  /** Патч v3.8.1 §6: TTL cross-project кэша workspace — 7 дней. */
  workspaceCacheTtlMs: 7 * 24 * 60 * 60 * 1000,
  minDepth: 10,
  maxDepth: 200,
} as const;

export type SerpStatus = "found" | "not_found" | "unavailable";

export interface SerpUnitReport {
  query: string;
  engine: SerpEngine;
  region: string;
  device: SerpDevice;
  method: SerpCacheMethod;
  provider: string;
  status: SerpStatus;
  /** 1-based позиция в organic; null — not_found/unavailable. */
  organicPosition: number | null;
  rankingUrl: string | null;
  ourUrls: string[];
  /** Несколько наших URL в выдаче — сигнал каннибализации (§11.6). */
  cannibalization: boolean;
  cached: boolean;
  /** Патч v3.8.1 §6: `internal_cache`, если результат из кэша другого проекта workspace. */
  cacheSource: "project" | "internal_cache" | "fresh";
  depthChecked: number | null;
  features: SerpFeatures;
  organic: SerpOrganicResult[];
  error: string | null;
}

export interface SerpHandlerOptions {
  /** Ключ Yandex Cloud Search API; в проде берётся из env. */
  cloud?: CloudSerpOptions;
  /** Фикстуры для тестов/e2e (в обычном запуске отсутствуют). */
  fixtures?: SerpFixtureMap;
  /**
   * Браузерный транспорт для browser-метода SERP (GAP-02).
   * В воркере создаётся через Playwright и инъектируется сюда.
   */
  browserTransport?: BrowserSerpTransportOptions["transport"];
  /**
   * Фабрика Playwright-транспорта (§11.1). Вызывается один раз на джобу в
   * browser-lane при включённом SERP_BROWSER_ENABLED; тесты/e2e подменяют её,
   * чтобы не поднимать браузер.
   */
  createSerpTransport?: () => Promise<SerpTransport>;
  /**
   * Принудительный метод сбора. Нужен kind-ам, которые всегда идут в
   * service-lane (`query_analysis`): у них `job.method` не разрешается, а SERP
   * всё равно собирается через облако, а не через браузер.
   */
  method?: SerpCacheMethod;
  cacheTtlMs?: number;
  /**
   * Патч v3.8.1 §6: cross-project cache — при промахе своего кэша искать
   * выдачу, собранную другим проектом workspace (по умолчанию включено).
   */
  workspaceCache?: boolean;
  workspaceCacheTtlMs?: number;
  maxQueries?: number;
  /** Инъекция времени для проверки TTL. */
  now?: () => Date;
  /**
   * Загрузчик страниц для `mode=serp_metrics` (F-T2-03). По умолчанию настоящий
   * `fetchPage`; тесты подменяют его, чтобы не ходить в сеть.
   */
  fetchPageImpl?: typeof fetchPage;
}

export interface SerpTarget {
  query: string;
  engine: SerpEngine;
  region: string;
  device: SerpDevice;
  depth: number;
  domain: string | null;
  projectId: string | null;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeEngine(value: unknown): SerpEngine | null {
  return value === "yandex" || value === "google" ? value : null;
}

function normalizeDevice(value: unknown): SerpDevice | null {
  return value === "desktop" || value === "mobile" || value === "tablet" ? value : null;
}

export function clampDepth(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return SERP_LIMITS.minDepth;
  return Math.min(SERP_LIMITS.maxDepth, Math.max(SERP_LIMITS.minDepth, Math.floor(numeric)));
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function targetDomainMatches(result: SerpOrganicResult, target: string): boolean {
  let normalized: string;
  try {
    normalized = normalizeHostname(target);
  } catch {
    return false;
  }
  const targetDomain = registrableDomain(normalized) ?? normalized;
  const resultDomain = result.domain ?? result.host;
  return resultDomain === targetDomain;
}

function methodOf(job: JobContext["job"]): SerpCacheMethod | null {
  return job.method === "cloud" || job.method === "browser" ? job.method : null;
}

export function jobErrorFor(reason: SerpFailureReason, detail: string): JobError {
  switch (reason) {
    case "engine_unavailable":
      return new JobError("engine_unavailable", detail);
    case "rate_limited":
      return new JobError("rate_limited", detail);
    case "captcha":
      return new JobError("captcha_timeout", detail);
    case "invalid_response":
      return new JobError("parse_error", detail);
    case "provider_error":
      return new JobError("provider_error", detail);
    default:
      return new JobError("source_unavailable", detail);
  }
}

/**
 * Цели сбора: `tracked_keywords` (фразы проекта) либо явные query/queries.
 * Домен нужен только точечной проверке — для ТОП-URL он не обязателен.
 */
export async function buildSerpTargets(
  ctx: JobContext,
  store: DomainStore,
  options: SerpHandlerOptions = {},
): Promise<SerpTarget[]> {
  const payload = ctx.job.payload;
  const engine = normalizeEngine(payload.engine) ?? "yandex";
  const device = normalizeDevice(payload.device) ?? "desktop";
  const region = payloadString(payload, "region");
  if (!region) {
    throw new JobError("validation", "serp: payload.region обязателен");
  }
  const depth = clampDepth(payload.depth);
  const projectId = payloadString(payload, "projectId");
  const explicitDomain = payloadString(payload, "domain");
  const maxQueries = options.maxQueries ?? SERP_LIMITS.maxQueriesPerRun;

  if (payload.mode === "tracked_keywords") {
    if (!projectId) {
      throw new JobError("validation", "serp: mode=tracked_keywords требует payload.projectId");
    }
    const rows = await store.listTrackedKeywords(projectId, maxQueries);
    if (rows.length === 0) {
      throw new JobError(
        "validation",
        "serp: у проекта нет фраз для tracked_keywords (сначала импорт/набор ключей)",
      );
    }
    const domain = explicitDomain ?? (await store.getProjectDomain(projectId));
    return rows.slice(0, maxQueries).map((row) => ({
      query: row.phrase,
      engine: normalizeEngine(row.engine) ?? engine,
      region: row.region ?? region,
      device: normalizeDevice(row.deviceDefault) ?? device,
      depth,
      domain,
      projectId,
    }));
  }

  const keywordSetId = payloadString(payload, "keywordSetId");
  if (keywordSetId) {
    if (!projectId) {
      throw new JobError("validation", "serp: keywordSetId требует payload.projectId");
    }
    const rows = await store.listKeywordsBySet(keywordSetId, projectId, maxQueries);
    if (rows.length === 0) {
      throw new JobError("validation", "serp: набор keywordSetId пуст или не найден");
    }
    let domain = explicitDomain;
    const needsDomainForSet =
      ctx.job.kind === "serp_position_check" ||
      ctx.job.kind === "competitor_discovery" ||
      payload.mode === "serp_metrics";
    if (!domain && needsDomainForSet) {
      domain = await store.getProjectDomain(projectId);
    }
    if (!domain && needsDomainForSet) {
      throw new JobError(
        "validation",
        "serp: нужен payload.domain или projectId с доменом проекта",
      );
    }
    return rows.slice(0, maxQueries).map((row) => ({
      query: row.phrase,
      engine,
      region,
      device,
      depth,
      domain,
      projectId,
    }));
  }

  const rawQueries = Array.isArray(payload.queries)
    ? payload.queries.filter((value): value is string => typeof value === "string")
    : [];
  const singleQuery = payloadString(payload, "query");
  const queries =
    rawQueries.length > 0
      ? rawQueries.map((value) => value.trim()).filter((value) => value.length > 0)
      : singleQuery
        ? [singleQuery]
        : [];

  if (queries.length === 0) {
    throw new JobError("validation", "serp: нужен payload.query или payload.queries");
  }
  if (queries.length > maxQueries) {
    throw new JobError(
      "validation",
      `serp: слишком много запросов в одной джобе (${queries.length} > ${maxQueries})`,
    );
  }

  let domain = explicitDomain;
  const needsDomain =
    ctx.job.kind === "serp_position_check" ||
    ctx.job.kind === "competitor_discovery" ||
    payload.mode === "serp_metrics";
  if (!domain && needsDomain && projectId) {
    domain = await store.getProjectDomain(projectId);
  }
  if (!domain && needsDomain) {
    throw new JobError(
      "validation",
      "serp: нужен payload.domain или projectId с доменом проекта",
    );
  }

  return queries.map((query) => ({ query, engine, region, device, depth, domain, projectId }));
}

/** Один запрос: кэш → провайдер → нормализация organic/features → unit-отчёт. */
export async function collectSerpTarget(
  ctx: JobContext,
  store: DomainStore,
  target: SerpTarget,
  options: SerpHandlerOptions = {},
): Promise<SerpUnitReport> {
  const request: SerpRequest = {
    engine: target.engine,
    query: target.query,
    region: target.region,
    device: target.device,
    depth: target.depth,
  };

  const selection = selectSerpProvider({
    request,
    method: options.method ?? methodOf(ctx.job),
    ...(options.cloud ? { cloud: options.cloud } : {}),
    ...(options.fixtures ? { fixtures: options.fixtures } : {}),
    ...(options.browserTransport ? { browserTransport: options.browserTransport } : {}),
  });

  const ttl = options.cacheTtlMs ?? SERP_LIMITS.cacheTtlMs;
  const now = options.now?.() ?? new Date();
  const cachedRow = await store.findSerpCache(
    {
      engine: request.engine,
      query: request.query,
      region: request.region,
      device: request.device,
      method: selection.provider.method,
    },
    ttl,
    now,
    // Патч v3.8.1 §6: project-кэш — только свои записи.
    target.projectId ?? undefined,
  );

  let outcome: SerpOutcome | null = null;
  let cached = false;
  /** Патч v3.8.1 §6: результат взят из кэша другого проекта workspace. */
  let internalCache: { fetchedAt: string; originProjectId: string | null } | null = null;
  if (cachedRow) {
    outcome = {
      ok: true,
      provider: cachedRow.provider,
      method: cachedRow.method === "browser" ? "browser" : "cloud",
      fetchedAt: cachedRow.fetchedAt.toISOString(),
      organic: normalizeOrganic(cachedRow.organicResults),
      features: normalizeFeatures(cachedRow.serpFeatures),
    };
    cached = true;
  } else {
    // §11.7 + патч v3.8.1 §6: своего кэша нет — проверяем workspace-кэш.
    const workspaceId = options.workspaceCache !== false
      ? await store.getProjectWorkspaceId(target.projectId ?? "")
      : null;
    const workspaceRow =
      workspaceId !== null
        ? await store.findWorkspaceSerpCache(
            workspaceId,
            {
              engine: request.engine,
              query: request.query,
              region: request.region,
              device: request.device,
              method: selection.provider.method,
            },
            options.workspaceCacheTtlMs ?? SERP_LIMITS.workspaceCacheTtlMs,
            now,
            target.projectId ?? undefined,
          )
        : null;
    if (workspaceRow) {
      outcome = {
        ok: true,
        provider: workspaceRow.provider,
        method: workspaceRow.method === "browser" ? "browser" : "cloud",
        fetchedAt: workspaceRow.fetchedAt.toISOString(),
        organic: normalizeOrganic(workspaceRow.organicResults),
        features: normalizeFeatures(workspaceRow.serpFeatures),
      };
      cached = true;
      internalCache = {
        fetchedAt: workspaceRow.fetchedAt.toISOString(),
        originProjectId: workspaceRow.originProjectId,
      };
    }
  }
  if (outcome === null) {
    outcome = await selection.provider.fetch(request);
    if (outcome.ok) {
      await store.saveSerpCache({
        engine: request.engine,
        query: request.query,
        region: request.region,
        device: request.device,
        method: outcome.method,
        fetchedAt: new Date(outcome.fetchedAt),
        organicResults: outcome.organic,
        serpFeatures: { ...outcome.features },
        provider: outcome.provider,
        projectId: target.projectId,
      });
    }
  }

  if (!outcome.ok) {
    return {
      query: target.query,
      engine: target.engine,
      region: target.region,
      device: target.device,
      method: outcome.method,
      provider: outcome.provider,
      status: "unavailable",
      organicPosition: null,
      rankingUrl: null,
      ourUrls: [],
      cannibalization: false,
      cached,
      cacheSource: "fresh",
      depthChecked: null,
      features: emptyFeatures(),
      organic: [],
      error: `${outcome.reason}: ${outcome.error}`,
    };
  }

  const targetDomain = target.domain;
  const ourResults =
    targetDomain !== null
      ? outcome.organic.filter((row) => targetDomainMatches(row, targetDomain))
      : [];
  const first = ourResults[0] ?? null;
  const ourUrls = uniqueStrings(ourResults.map((row) => row.url));
  // Для serp_collect домена нет: «найдено» здесь означает, что выдача получена.
  const status: SerpStatus =
    targetDomain === null
      ? outcome.organic.length > 0
        ? "found"
        : "not_found"
      : first
        ? "found"
        : "not_found";

  return {
    query: target.query,
    engine: target.engine,
    region: target.region,
    device: target.device,
    method: outcome.method,
    provider: outcome.provider,
    status,
    organicPosition: first?.position ?? null,
    rankingUrl: first?.url ?? null,
    ourUrls,
    cannibalization: ourUrls.length > 1,
    cached,
    cacheSource: internalCache ? "internal_cache" : cached ? "project" : "fresh",
    depthChecked: outcome.organic.length,
    features: outcome.features,
    organic: outcome.organic,
    error: null,
  };
}
