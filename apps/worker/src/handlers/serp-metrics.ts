import { JobError, normalizeHostname, registrableDomain } from "@seo/shared";
import { approximatePixelWidth, extractPageFacts } from "@seo/core";
import type { fetchPage } from "@seo/crawler";
import { mapWithConcurrency } from "./concurrency";
import {
  SERP_LIMITS,
  buildSerpTargets,
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpTarget,
} from "./serp-core";
import type { DomainStore } from "./store";
import type { JobContext, HandlerResult } from "./types";

/**
 * F-T2-03 «Анализ ТОП-10 по показателям»: SERP → краул-lite каждого домена →
 * метрики (title/H1/объём/schema/TTFB/коммерческие сигналы) → сравнение с нашим.
 *
 * Краул-lite — один GET на URL без рендера и без обхода: это не аудит сайта, а
 * снимок страницы из выдачи. Метрики считаются теми же детерминированными
 * хелперами `@seo/core`, что и в аудите, поэтому цифры сопоставимы.
 *
 * Честность: недоступная страница даёт строку с `error`, а не нулевые метрики;
 * медианы считаются только по реально прочитанным страницам.
 */

export const SERP_METRICS_LIMITS = {
  /** Сколько страниц конкурентов разрешено тянуть за одну unit-джобу. */
  maxPages: 100,
  topN: 10,
  concurrency: 3,
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
} as const;

export interface DomainMetricsRow {
  url: string;
  host: string;
  domain: string | null;
  /** Позиция в organic, 1-based. */
  position: number;
  ours: boolean;
  status: number | null;
  ttfbMs: number | null;
  bytes: number | null;
  title: string | null;
  titlePx: number | null;
  description: string | null;
  descriptionPx: number | null;
  h1: string[];
  h1Count: number;
  words: number;
  schemaTypes: string[];
  /** Найденные коммерческие признаки (детерминированно, по тексту страницы). */
  commercialSignals: string[];
  issues: string[];
  error: string | null;
}

export interface MetricsMedians {
  titlePx: number | null;
  descriptionPx: number | null;
  words: number | null;
  h1Count: number | null;
  ttfbMs: number | null;
  schemaCoverage: number;
}

export interface QueryMetricsReport {
  query: string;
  engine: string;
  region: string;
  device: string;
  method: string;
  provider: string;
  cached: boolean;
  top: number;
  checked: number;
  failed: number;
  /** Сколько URL выдачи не проверялось из-за лимита страниц. */
  skipped: number;
  rows: DomainMetricsRow[];
  medians: MetricsMedians | null;
  our: DomainMetricsRow | null;
  notes: string[];
  error: string | null;
}

export interface SerpMetricsReport {
  checkedAt: string;
  queryCount: number;
  pageLimit: number;
  pagesFetched: number;
  queries: QueryMetricsReport[];
  notes: string[];
}

/** Коммерческие признаки — подстроки в тексте страницы, без «догадок по домену». */
const COMMERCIAL_SIGNALS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: "price", pattern: /(?:^|\s)\d[\d\s]{0,9}(?:₽|руб\.?|р\.)/iu },
  { id: "cart", pattern: /(?<![\p{L}])(?:корзин|оформить заказ|купить)/iu },
  { id: "delivery", pattern: /(?<![\p{L}])(?:доставк|самовывоз)/iu },
  { id: "phone", pattern: /\+7[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/u },
  { id: "callback", pattern: /(?<![\p{L}])(?:заказать звонок|обратный звонок)/iu },
  { id: "credit", pattern: /(?<![\p{L}])(?:рассрочк|в кредит)/iu },
  { id: "guarantee", pattern: /(?<![\p{L}])гаранти/iu },
];

export function commercialSignals(text: string): string[] {
  if (!text) return [];
  return COMMERCIAL_SIGNALS.filter((signal) => signal.pattern.test(text)).map(
    (signal) => signal.id,
  );
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return Math.round(((left + right) / 2) * 100) / 100;
}

export function summarizeMetrics(rows: readonly DomainMetricsRow[]): MetricsMedians | null {
  const loaded = rows.filter((row) => row.error === null && row.status !== null);
  if (loaded.length === 0) return null;
  const schemaCount = loaded.filter((row) => row.schemaTypes.length > 0).length;
  return {
    titlePx: median(loaded.map((row) => row.titlePx).filter((value): value is number => value !== null)),
    descriptionPx: median(
      loaded.map((row) => row.descriptionPx).filter((value): value is number => value !== null),
    ),
    words: median(loaded.map((row) => row.words)),
    h1Count: median(loaded.map((row) => row.h1Count)),
    ttfbMs: median(
      loaded.map((row) => row.ttfbMs).filter((value): value is number => value !== null),
    ),
    schemaCoverage: Math.round((schemaCount / loaded.length) * 1000) / 1000,
  };
}

export interface MetricsDeps {
  loader: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  concurrency?: number;
}

async function measureUrl(
  url: string,
  position: number,
  target: SerpTarget,
  deps: MetricsDeps,
): Promise<DomainMetricsRow> {
  let host = "";
  let domain: string | null = null;
  try {
    host = normalizeHostname(new URL(url).hostname);
    domain = registrableDomain(host);
  } catch {
    host = "";
    domain = null;
  }
  const targetDomain = target.domain === null ? null : registrableDomain(target.domain) ?? target.domain;
  const ours = targetDomain !== null && domain !== null && domain === targetDomain;

  const base: DomainMetricsRow = {
    url,
    host,
    domain,
    position,
    ours,
    status: null,
    ttfbMs: null,
    bytes: null,
    title: null,
    titlePx: null,
    description: null,
    descriptionPx: null,
    h1: [],
    h1Count: 0,
    words: 0,
    schemaTypes: [],
    commercialSignals: [],
    issues: [],
    error: null,
  };

  try {
    const page = await deps.loader(url, {
      timeoutMs: deps.timeoutMs ?? SERP_METRICS_LIMITS.timeoutMs,
      maxBytes: deps.maxBytes ?? SERP_METRICS_LIMITS.maxBytes,
    });
    const facts = extractPageFacts(page.body, page.finalUrl, {
      ttfbMs: page.ttfbMs,
      contentType: page.contentType,
    });
    const issues: string[] = [];
    if (page.status >= 400) issues.push(`Код ответа ${page.status}`);
    if (!facts.title) issues.push("title отсутствует");
    if (!facts.h1[0]) issues.push("h1 отсутствует");
    if (facts.schemaTypes.length === 0) issues.push("schema.org отсутствует");

    return {
      ...base,
      status: page.status,
      ttfbMs: page.ttfbMs,
      bytes: page.bytes,
      title: facts.title,
      titlePx: facts.title ? approximatePixelWidth(facts.title) : null,
      description: facts.description,
      descriptionPx: facts.description ? approximatePixelWidth(facts.description) : null,
      h1: facts.h1,
      h1Count: facts.h1.length,
      words: facts.wordCount,
      schemaTypes: facts.schemaTypes,
      commercialSignals: commercialSignals(facts.text),
      issues,
      error: null,
    };
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface MetricsRunInput {
  ctx: JobContext;
  store: DomainStore;
  options: SerpHandlerOptions;
  deps: MetricsDeps;
}

/** Один запрос: выдача (из кэша) → краул-lite TOP-N → сравнение с нашим URL. */
export async function analyzeQueryMetrics(
  input: MetricsRunInput,
  target: SerpTarget,
  budget: { pages: number },
): Promise<QueryMetricsReport> {
  const { ctx, store, options, deps } = input;
  const serp = await collectSerpTarget(ctx, store, target, options);
  const limit = Math.min(target.depth, SERP_METRICS_LIMITS.topN);
  const candidates = serp.organic.slice(0, limit);
  const notes: string[] = [];

  const allowed = candidates.slice(0, Math.max(0, budget.pages));
  const skipped = candidates.length - allowed.length;
  if (skipped > 0) {
    notes.push(`лимит страниц исчерпан: не проверено ${skipped} URL`);
  }
  budget.pages -= allowed.length;

  const rows = await mapWithConcurrency(
    allowed,
    deps.concurrency ?? SERP_METRICS_LIMITS.concurrency,
    (entry) => measureUrl(entry.url, entry.position, target, deps),
  );

  const our = rows.find((row) => row.ours) ?? null;
  if (target.domain !== null && our === null) {
    notes.push(`наш домен ${target.domain} не найден в organic TOP-${limit}`);
  }
  if (serp.status === "unavailable") {
    notes.push(serp.error ?? "выдача недоступна");
  }

  return {
    query: target.query,
    engine: target.engine,
    region: target.region,
    device: target.device,
    method: serp.method,
    provider: serp.provider,
    cached: serp.cached,
    top: candidates.length,
    checked: rows.filter((row) => row.error === null).length,
    failed: rows.filter((row) => row.error !== null).length,
    skipped,
    rows,
    medians: summarizeMetrics(rows),
    our,
    notes,
    error: serp.error,
  };
}

export function createSerpMetricsRunner(
  store: DomainStore,
  options: SerpHandlerOptions,
  deps: MetricsDeps,
) {
  return async (ctx: JobContext): Promise<HandlerResult> => {
    const targets = await buildSerpTargets(ctx, store, options);
    if (targets.every((target) => target.domain === null)) {
      throw new JobError(
        "validation",
        "serp_metrics: нужен payload.domain или projectId с доменом проекта",
      );
    }

    const pageLimit = SERP_METRICS_LIMITS.maxPages;
    const budget = { pages: pageLimit };
    const queries: QueryMetricsReport[] = [];

    for (const target of targets) {
      if (ctx.signal.aborted) {
        throw new JobError("cancelled", "serp_metrics aborted between queries");
      }
      if (budget.pages <= 0) {
        queries.push({
          query: target.query,
          engine: target.engine,
          region: target.region,
          device: target.device,
          method: "cloud",
          provider: "-",
          cached: false,
          top: 0,
          checked: 0,
          failed: 0,
          skipped: 0,
          rows: [],
          medians: null,
          our: null,
          notes: ["лимит страниц исчерпан до этой фразы"],
          error: null,
        });
        continue;
      }
      queries.push(await analyzeQueryMetrics({ ctx, store, options, deps }, target, budget));
    }

    const report: SerpMetricsReport = {
      checkedAt: new Date().toISOString(),
      queryCount: queries.length,
      pageLimit,
      pagesFetched: queries.reduce((sum, query) => sum + query.checked + query.failed, 0),
      queries,
      notes: [
        `глубина сравнения ограничена TOP-${SERP_METRICS_LIMITS.topN}`,
        `страниц за джобу: не более ${pageLimit}`,
      ],
    };

    await store.updateRunManifest(ctx.job.runId, { serpMetrics: report });

    const failed = queries.filter((query) => query.error !== null).length;
    ctx.log.info("serp metrics finished", {
      queries: queries.length,
      pagesFetched: report.pagesFetched,
      failedQueries: failed,
    });

    if (failed === queries.length && queries.length > 0) {
      const first = queries[0];
      if (first?.error) throw new JobError("source_unavailable", first.error);
    }

    return {
      completeness:
        queries.length === 0 ? 0 : (queries.length - failed) / queries.length,
    };
  };
}

/** Пределы, которые видит пользователь в отчёте. */
export const SERP_METRICS_INFO = {
  maxPages: SERP_METRICS_LIMITS.maxPages,
  topN: SERP_METRICS_LIMITS.topN,
  cacheTtlMs: SERP_LIMITS.cacheTtlMs,
} as const;
