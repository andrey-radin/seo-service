import {
  OPTIMIZATION_LIMITS,
  RULES,
  approximatePixelWidth,
  extractPageFacts,
  scoreOptimization,
  type OptimizationMedians,
  type OptimizationPage,
  type OptimizationResult,
  type OptimizationThresholds,
  type OptimizationZoneStats,
  type RuleFinding,
} from "@seo/core";
import { JobError } from "@seo/shared";
import type { FetchResult, fetchPage } from "@seo/crawler";
// fetchPage остаётся типом для options.fetchPageImpl и сервисного пути.
import { mapWithConcurrency } from "./concurrency";
import { toFindingRecords } from "./crawl";
import { openPageLoader, type RenderTransportFactory, type ResolveHost } from "../browser/render-loader";
import {
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpStatus,
  type SerpTarget,
} from "./serp-core";
import { withSerpBrowser, type SerpBrowserHandle } from "./serp-browser";
import type { DomainStore } from "./store";
import { pageZones, thresholdsFromConfig } from "./text-analyzer";
import { analyzeZoneRelevance } from "./zone-relevance";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-11 «Оценка качества оптимизации (URL×запрос)» (§17.13 + §17.11/12).
 *
 * Одна unit-джоба на список пар URL×запрос. Для каждой пары:
 *  - страница читается один раз (`fetchPage`), факты — общим `extractPageFacts`;
 *  - распределение запроса по зонам — `analyzeZoneRelevance` (F-T1-09);
 *  - опционально собирается TOP-10 и читается краул-lite, чтобы получить медианы
 *    покрытия/объёма/длины Title. Без ТОП работают абсолютные пороги, а в отчёте
 *    стоит пометка — «0 вместо медианы» не подставляется;
 *  - сработавшие правила §17.22 идут в `findings`, скор — в
 *    `scores(kind=optimization, scope=page)`.
 *
 * Рекомендации — детерминированные подсказки по проверкам, без LLM: LLM-нарратив
 * в ТЗ опционален, а выдуманный текст в отчёте хуже его отсутствия.
 */

export interface OptimizationScorePairInput {
  url: string;
  query: string;
}

export interface OptimizationSerpSummary {
  status: SerpStatus;
  provider: string;
  cached: boolean;
  top: number;
  checked: number;
  failed: number;
  error: string | null;
}

export interface OptimizationScoreRow {
  url: string;
  query: string;
  source: {
    finalUrl: string;
    status: number;
    contentType: string | null;
  } | null;
  /** Итоговый per-page скор; null — страницу не удалось оценить. */
  score: number | null;
  relevance: number | null;
  technical: number | null;
  rulePenalty: number | null;
  components: OptimizationResult["components"];
  recommendations: OptimizationResult["recommendations"];
  medians: OptimizationMedians | null;
  serp: OptimizationSerpSummary | null;
  findings: number;
  error: string | null;
  notes: string[];
}

export interface OptimizationScoreReport {
  checkedAt: string;
  projectId: string;
  region: string;
  device: string;
  engine: string;
  useSerpMedian: boolean;
  pairs: number;
  scored: number;
  failed: number;
  medianPages: number;
  rows: OptimizationScoreRow[];
  notes: string[];
}

export interface OptimizationScoreHandlerOptions {
  serp?: SerpHandlerOptions;
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  concurrency?: number;
  maxMedianPages?: number;
  now?: () => Date;
  /** Фабрика рендер-транспорта для browser-lane (инъекция в тестах). */
  renderTransportFactory?: RenderTransportFactory;
  resolveHost?: ResolveHost;
}

interface MedianRow {
  titlePx: number | null;
  words: number;
  h1Count: number;
  h2Count: number;
  titleCoverage: number;
  h1Coverage: number;
  h2Coverage: number;
  bodyCoverage: number;
  densityPct: number;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeDevice(raw: unknown): "desktop" | "mobile" | "tablet" {
  return raw === "mobile" || raw === "tablet" ? raw : "desktop";
}

function normalizeEngine(raw: unknown): "yandex" | "google" {
  return raw === "google" ? "google" : "yandex";
}

function isHtml(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

function parsePairs(raw: unknown): OptimizationScorePairInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new JobError("validation", "optimization_score: нужен непустой payload.pairs");
  }
  if (raw.length > OPTIMIZATION_LIMITS.maxPairs) {
    throw new JobError(
      "validation",
      `optimization_score: слишком много пар (${raw.length} > ${OPTIMIZATION_LIMITS.maxPairs})`,
    );
  }

  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new JobError("validation", `optimization_score: pairs[${index}] должен быть объектом`);
    }
    const record = entry as Record<string, unknown>;
    const url = payloadString(record, "url");
    const query = payloadString(record, "query");
    if (!url || !query) {
      throw new JobError(
        "validation",
        `optimization_score: pairs[${index}] требует url и query`,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new JobError("validation", `optimization_score: pairs[${index}].url некорректен`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new JobError(
        "validation",
        `optimization_score: pairs[${index}].url должен быть http(s)`,
      );
    }
    return { url, query };
  });
}

function toZoneStats(stat: {
  lemmas: string[];
  coverage: Record<string, number>;
  phraseMatch: Record<string, boolean>;
  densityPct: Record<string, number>;
}): OptimizationZoneStats {
  return {
    lemmas: stat.lemmas,
    coverage: {
      title: stat.coverage.title ?? 0,
      h1: stat.coverage.h1 ?? 0,
      h2: stat.coverage.h2 ?? 0,
      body: stat.coverage.body ?? 0,
    },
    phraseMatch: {
      title: stat.phraseMatch.title ?? false,
      h1: stat.phraseMatch.h1 ?? false,
      h2: stat.phraseMatch.h2 ?? false,
      body: stat.phraseMatch.body ?? false,
    },
    densityPct: {
      title: stat.densityPct.title ?? 0,
      h1: stat.densityPct.h1 ?? 0,
      h2: stat.densityPct.h2 ?? 0,
      body: stat.densityPct.body ?? 0,
    },
  };
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return Math.round(((left + right) / 2) * 100) / 100;
}

export function summarizeOptimizationMedians(
  rows: readonly MedianRow[],
): OptimizationMedians | null {
  if (rows.length === 0) return null;
  return {
    documents: rows.length,
    titlePx: medianOf(
      rows.map((row) => row.titlePx).filter((value): value is number => value !== null),
    ),
    words: medianOf(rows.map((row) => row.words)),
    h1Count: medianOf(rows.map((row) => row.h1Count)),
    h2Count: medianOf(rows.map((row) => row.h2Count)),
    titleCoverage: medianOf(rows.map((row) => row.titleCoverage)),
    h1Coverage: medianOf(rows.map((row) => row.h1Coverage)),
    h2Coverage: medianOf(rows.map((row) => row.h2Coverage)),
    bodyCoverage: medianOf(rows.map((row) => row.bodyCoverage)),
    densityPct: medianOf(rows.map((row) => row.densityPct)),
  };
}

interface AnalyzedPage {
  facts: ReturnType<typeof extractPageFacts>;
  page: FetchResult;
  zoneStats: OptimizationZoneStats;
  metrics: ReturnType<typeof analyzeZoneRelevance>["page"]["metrics"];
  thresholds: OptimizationThresholds;
}

function analyzeLoadedPage(
  loaded: FetchResult,
  url: string,
  query: string,
  thresholds: OptimizationThresholds,
): AnalyzedPage {
  if (!isHtml(loaded.contentType)) {
    throw new JobError(
      "validation",
      `optimization_score: ${loaded.finalUrl || url} — не HTML (${loaded.contentType ?? "unknown"})`,
    );
  }
  const facts = extractPageFacts(loaded.body, loaded.finalUrl || url, {
    ttfbMs: loaded.ttfbMs,
    contentType: loaded.contentType,
  });
  const report = analyzeZoneRelevance({
    source: {
      url,
      finalUrl: loaded.finalUrl || url,
      status: loaded.status,
      contentType: loaded.contentType,
    },
    zones: pageZones(facts),
    queries: [query],
    thresholds,
    ...(thresholds.zoneDensityMax === undefined
      ? {}
      : { zoneDensityMax: thresholds.zoneDensityMax }),
    useSerpMedian: false,
  });
  const stat = report.queries[0];
  if (!stat) {
    throw new JobError(
      "validation",
      `optimization_score: запрос «${query}» состоит только из стоп-слов`,
    );
  }
  return {
    facts,
    page: loaded,
    zoneStats: toZoneStats(stat),
    metrics: report.page.metrics,
    thresholds,
  };
}

function medianRowOf(analyzed: AnalyzedPage): MedianRow {
  return {
    titlePx: analyzed.facts.title ? approximatePixelWidth(analyzed.facts.title) : null,
    words: analyzed.metrics.words,
    h1Count: analyzed.facts.h1.length,
    h2Count: analyzed.facts.h2.length,
    titleCoverage: analyzed.zoneStats.coverage.title,
    h1Coverage: analyzed.zoneStats.coverage.h1,
    h2Coverage: analyzed.zoneStats.coverage.h2,
    bodyCoverage: analyzed.zoneStats.coverage.body,
    densityPct: analyzed.zoneStats.densityPct.body,
  };
}

function evaluateRules(
  facts: ReturnType<typeof extractPageFacts>,
  thresholds: Readonly<Record<string, number>>,
): RuleFinding[] {
  const context = { crawlablePages: 1, thresholds };
  const findings: RuleFinding[] = [];
  for (const rule of RULES) {
    findings.push(...rule.evaluate(facts, context));
  }
  return findings;
}

export function createOptimizationScoreHandler(
  store: DomainStore,
  options: OptimizationScoreHandlerOptions = {},
): JobHandler {
  return {
    id: "optimization-score",
    kinds: ["optimization_score"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const payload = ctx.job.payload;
      const pageLoader = await openPageLoader({
        kind: "optimization_score",
        lane: ctx.job.lane,
        renderJs: payload.renderJs,
        ...(options.fetchPageImpl ? { fetchPageImpl: options.fetchPageImpl } : {}),
        ...(options.renderTransportFactory
          ? { renderTransportFactory: options.renderTransportFactory }
          : {}),
        ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
      });
      let serpHandle: SerpBrowserHandle | null = null;
      try {
      const loader = pageLoader.loader;
      const projectId = payloadString(payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", "optimization_score: payload.projectId обязателен");
      }

      const pairs = parsePairs(payload.pairs);
      const region = payloadString(payload, "region") ?? "213";
      const device = normalizeDevice(payload.device);
      const engine = normalizeEngine(payload.engine);
      const useSerpMedian = payload.useSerpMedian !== false;
      if (useSerpMedian && engine === "google" && ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "optimization_score: Google SERP доступен только в browser-lane — включите renderJs=true",
        );
      }
      const serpMethod =
        engine === "google" || options.serp?.method === "browser"
          ? "browser"
          : (options.serp?.method ?? "cloud");
      let serpOptions: SerpHandlerOptions = {
        ...(options.serp ?? {}),
        method: serpMethod,
      };
      if (ctx.job.lane === "browser" && serpMethod === "browser") {
        serpHandle = await withSerpBrowser(ctx, serpOptions);
        serpOptions = serpHandle.options;
      }

      const scoring = await store.getActiveScoringConfig();
      const thresholds: OptimizationThresholds = {
        ...thresholdsFromConfig(scoring?.thresholds),
        ...(typeof scoring?.thresholds?.zoneDensityMax === "number"
          ? { zoneDensityMax: scoring.thresholds.zoneDensityMax }
          : {}),
        ...(typeof scoring?.thresholds?.titleMinPx === "number"
          ? { titleMinPx: scoring.thresholds.titleMinPx }
          : {}),
        ...(typeof scoring?.thresholds?.titleMaxPx === "number"
          ? { titleMaxPx: scoring.thresholds.titleMaxPx }
          : {}),
      };
      const ruleThresholds: Readonly<Record<string, number>> = scoring?.thresholds ?? {};
      const scoringVersion = scoring?.version ?? "1.0.0";
      const ruleIds = RULES.map((rule) => rule.id);
      const timeoutMs = options.timeoutMs ?? OPTIMIZATION_LIMITS.timeoutMs;
      const maxBytes = options.maxBytes ?? OPTIMIZATION_LIMITS.maxBytes;

      const rows: OptimizationScoreRow[] = [];
      const findingsByKey = new Map<string, RuleFinding>();
      let budget = options.maxMedianPages ?? OPTIMIZATION_LIMITS.maxMedianPages;
      let medianPages = 0;
      let scored = 0;

      for (const pair of pairs) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "optimization_score aborted between pairs");
        }

        const notes: string[] = [];
        let analyzed: AnalyzedPage;
        try {
          const loaded = await loader(pair.url, { timeoutMs, maxBytes });
          analyzed = analyzeLoadedPage(loaded, pair.url, pair.query, thresholds);
        } catch (error) {
          rows.push({
            url: pair.url,
            query: pair.query,
            source: null,
            score: null,
            relevance: null,
            technical: null,
            rulePenalty: null,
            components: [],
            recommendations: [],
            medians: null,
            serp: null,
            findings: 0,
            error: error instanceof Error ? error.message : String(error),
            notes,
          });
          continue;
        }

        const page: OptimizationPage = {
          title: analyzed.facts.title,
          titlePx: analyzed.facts.title ? approximatePixelWidth(analyzed.facts.title) : null,
          h1Count: analyzed.facts.h1.length,
          h2Count: analyzed.facts.h2.length,
          words: analyzed.metrics.words,
          metrics: analyzed.metrics,
        };
        const ruleFindings = evaluateRules(analyzed.facts, ruleThresholds);
        for (const finding of ruleFindings) {
          findingsByKey.set(`${finding.ruleId}|${finding.url}|${finding.message}`, finding);
        }

        let medians: OptimizationMedians | null = null;
        let serpSummary: OptimizationSerpSummary | null = null;

        if (useSerpMedian) {
          const target: SerpTarget = {
            query: pair.query,
            engine,
            region,
            device,
            depth: OPTIMIZATION_LIMITS.topN,
            domain: null,
            projectId,
          };
          const serp = await collectSerpTarget(ctx, store, target, serpOptions);
          const candidates = serp.organic.slice(0, OPTIMIZATION_LIMITS.topN);
          const allowed = candidates.slice(0, Math.max(0, budget));
          const skipped = candidates.length - allowed.length;
          budget -= allowed.length;

          const medianRows = await mapWithConcurrency(
            allowed,
            options.concurrency ?? OPTIMIZATION_LIMITS.concurrency,
            async (entry): Promise<MedianRow | null> => {
              try {
                const loaded = await loader(entry.url, { timeoutMs, maxBytes });
                if (loaded.status >= 400) return null;
                const competitor = analyzeLoadedPage(
                  loaded,
                  entry.url,
                  pair.query,
                  thresholds,
                );
                return medianRowOf(competitor);
              } catch {
                return null;
              }
            },
          );
          const loadedRows = medianRows.filter((row): row is MedianRow => row !== null);
          medianPages += loadedRows.length;
          medians = summarizeOptimizationMedians(loadedRows);

          serpSummary = {
            status: serp.status,
            provider: serp.provider,
            cached: serp.cached,
            top: candidates.length,
            checked: loadedRows.length,
            failed: allowed.length - loadedRows.length,
            error: serp.error,
          };

          if (serp.status === "unavailable") {
            notes.push(`выдача недоступна: ${serp.error ?? "нет данных"} — абсолютные пороги`);
          } else if (medians === null) {
            notes.push("страницы ТОП не прочитаны — медиана не посчитана, абсолютные пороги");
          }
          if (skipped > 0) {
            notes.push(`лимит страниц медианы исчерпан: пропущено ${skipped} URL`);
          }
        } else {
          notes.push("useSerpMedian=false: медиана ТОП не собиралась, абсолютные пороги");
        }

        const result = scoreOptimization({
          page,
          zones: analyzed.zoneStats,
          medians,
          thresholds,
          ruleFindings,
        });
        scored += 1;

        rows.push({
          url: pair.url,
          query: pair.query,
          source: {
            finalUrl: analyzed.page.finalUrl || pair.url,
            status: analyzed.page.status,
            contentType: analyzed.page.contentType,
          },
          score: result.value,
          relevance: result.relevance,
          technical: result.technical,
          rulePenalty: result.rulePenalty,
          components: result.components,
          recommendations: result.recommendations,
          medians,
          serp: serpSummary,
          findings: ruleFindings.length,
          error: null,
          notes,
        });
      }

      if (scored === 0) {
        const firstError = rows[0]?.error ?? "страницы недоступны";
        throw new JobError("source_unavailable", `optimization_score: ${firstError}`);
      }

      await store.replaceFindings(
        ctx.job.runId,
        ruleIds,
        toFindingRecords([...findingsByKey.values()]),
      );

      const scoreRecords = rows
        .filter((row): row is OptimizationScoreRow & { score: number } => row.score !== null)
        .map((row) => ({
          kind: "optimization" as const,
          scope: "page" as const,
          url: row.url,
          value: row.score,
          breakdown: {
            query: row.query,
            relevance: row.relevance,
            technical: row.technical,
            rulePenalty: row.rulePenalty,
            components: row.components,
            recommendations: row.recommendations,
            medians: row.medians,
            serp: row.serp,
            notes: row.notes,
          },
          scoringVersion,
        }));
      await store.replacePageScores(ctx.job.runId, "optimization", scoreRecords);

      const notes: string[] = [
        "скор = 0.7 × релевантность (Title/H1/H2/body) + 0.3 × техника по правилам §17.22",
        "рекомендации детерминированные: LLM-нарратив не вызывается",
      ];
      if (!useSerpMedian) {
        notes.push("медиана ТОП не запрашивалась — сравнение только с абсолютными порогами");
      }

      const report: OptimizationScoreReport = {
        checkedAt: (options.now?.() ?? new Date()).toISOString(),
        projectId,
        region,
        device,
        engine,
        useSerpMedian,
        pairs: pairs.length,
        scored,
        failed: pairs.length - scored,
        medianPages,
        rows,
        notes,
      };
      await store.updateRunManifest(ctx.job.runId, { optimizationScore: report });

      ctx.log.info("optimization score finished", {
        pairs: pairs.length,
        scored,
        failed: report.failed,
        medianPages,
      });

      return { completeness: scored / pairs.length };
      } finally {
        await serpHandle?.close();
        await pageLoader.close();
      }
    },
  };
}
