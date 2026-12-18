import { JobError } from "@seo/shared";
import {
  analyzeGeo,
  classifyIntent,
  commerciality,
  themeWords,
  type CompetitionLevel,
  type GeoAnalysis,
  type QueryIntent,
  type QueryLocalization,
  type ThemeWord,
} from "@seo/core";
import type { QueryMetricRecord, WordstatFrequencyRow } from "@seo/db";
import {
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpStatus,
  type SerpTarget,
} from "./serp-core";
import { bestFrequencies } from "./cluster-by-top";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-09 «Анализ спроса (интент)» (§17.2–17.3).
 *
 * Одна unit-джоба на список фраз. По каждой фразе собирается TOP-10, а при
 * заданном `compareRegion` — ещё и TOP-10 второго региона: без второй выдачи
 * геозависимость и локализация не считаются (не подменяются нулём).
 *
 * Честность:
 *  - интент — эвристика по маркерам, LLM не вызывается (её ответ не проверяем);
 *  - сезонность не считается: динамики Wordstat по месяцам в системе нет;
 *  - выдача недоступна → метрики по фразе `null` + пометка, а не «0%»;
 *  - `query_metrics` пишется только для фраз, найденных в наборе `keywordSetId`
 *    (таблица ссылается на `keywords.id`).
 */

export const QUERY_ANALYSIS_LIMITS = {
  maxPhrases: 200,
  depth: 10,
  /** Два региона × фраза — верхняя граница запросов на прогон. */
  maxSerpQueries: 400,
} as const;

export interface QueryAnalysisRegionState {
  region: string;
  status: SerpStatus;
  cached: boolean;
  error: string | null;
}

export interface QueryAnalysisRow {
  phrase: string;
  /** `keywords.id`, если фраза нашлась в наборе — иначе метрики не пишутся. */
  keywordId: string | null;
  intent: QueryIntent;
  commerciality: number | null;
  commercialShare: number | null;
  competition: number | null;
  competitionLevel: CompetitionLevel | null;
  overlap: number | null;
  geoDependence: number | null;
  localization: QueryLocalization | null;
  themeWords: ThemeWord[];
  /** Частота из глобального кэша Wordstat; null — данных нет. */
  frequency: number | null;
  regions: QueryAnalysisRegionState[];
}

export interface QueryAnalysisReport {
  checkedAt: string;
  projectId: string;
  keywordSetId: string | null;
  region: string;
  compareRegion: string | null;
  device: string;
  engine: string;
  depth: number;
  phrases: number;
  /** Фразы, по которым есть хотя бы одна выдача. */
  analysed: number;
  unavailable: number;
  cached: number;
  /** Сезонность: источника динамики нет, поле всегда null (не выдумка). */
  seasonality: null;
  persisted: number;
  rows: QueryAnalysisRow[];
  notes: string[];
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeDevice(raw: unknown): "desktop" | "mobile" | "tablet" {
  return raw === "mobile" || raw === "tablet" ? raw : "desktop";
}

function normalizePhrases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const phrase = value.trim();
    if (phrase.length === 0) continue;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(phrase);
  }
  return result;
}

export function createQueryAnalysisHandler(
  store: DomainStore,
  options: SerpHandlerOptions = {},
): JobHandler {
  // query_analysis всегда в service-lane, поэтому метод сбора фиксирован:
  // облачный SERP. Фикстуры (тесты/e2e) подменяют провайдера сами.
  const serpOptions: SerpHandlerOptions = { ...options, method: options.method ?? "cloud" };

  return {
    id: "query-analysis",
    kinds: ["query_analysis"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const payload = ctx.job.payload;
      const projectId = payloadString(payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", "query_analysis: payload.projectId обязателен");
      }
      const region = payloadString(payload, "region");
      if (!region) {
        throw new JobError("validation", "query_analysis: payload.region обязателен");
      }
      const compareRegion = payloadString(payload, "compareRegion");
      if (compareRegion && compareRegion === region) {
        throw new JobError(
          "validation",
          "query_analysis: compareRegion должен отличаться от region",
        );
      }

      const keywordSetId = payloadString(payload, "keywordSetId");
      const device = normalizeDevice(payload.device);
      const engine = payload.engine === "google" ? "google" : "yandex";
      const depth = QUERY_ANALYSIS_LIMITS.depth;

      const keywordIdByPhrase = new Map<string, string>();
      let phrases = normalizePhrases(payload.phrases);
      if (keywordSetId) {
        const setRows = await store.listKeywordsBySet(
          keywordSetId,
          projectId,
          QUERY_ANALYSIS_LIMITS.maxPhrases + 1,
        );
        for (const row of setRows) {
          keywordIdByPhrase.set(row.phrase.trim().toLowerCase(), row.keywordId);
        }
        if (phrases.length === 0) {
          phrases = setRows.map((row) => row.phrase);
        }
      }

      if (phrases.length === 0) {
        throw new JobError(
          "validation",
          "query_analysis: нужен непустой phrases или набор keywordSetId с фразами",
        );
      }
      if (phrases.length > QUERY_ANALYSIS_LIMITS.maxPhrases) {
        throw new JobError(
          "validation",
          `query_analysis: слишком много фраз (${phrases.length} > ${QUERY_ANALYSIS_LIMITS.maxPhrases})`,
        );
      }

      const target = (query: string, targetRegion: string): SerpTarget => ({
        query,
        engine,
        region: targetRegion,
        device,
        depth,
        domain: null,
        projectId,
      });

      const rows: QueryAnalysisRow[] = [];
      let unavailable = 0;
      let cached = 0;
      let analysed = 0;
      let requested = 0;
      let succeeded = 0;

      for (const phrase of phrases) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "query_analysis aborted between phrases");
        }
        const main = await collectSerpTarget(ctx, store, target(phrase, region), serpOptions);
        requested += 1;
        if (main.cached) cached += 1;
        if (main.status !== "unavailable") succeeded += 1;
        const regionStates: QueryAnalysisRegionState[] = [
          { region, status: main.status, cached: main.cached, error: main.error },
        ];

        let second: Awaited<ReturnType<typeof collectSerpTarget>> | null = null;
        if (compareRegion) {
          second = await collectSerpTarget(ctx, store, target(phrase, compareRegion), serpOptions);
          requested += 1;
          if (second.cached) cached += 1;
          if (second.status !== "unavailable") succeeded += 1;
          regionStates.push({
            region: compareRegion,
            status: second.status,
            cached: second.cached,
            error: second.error,
          });
        }

        const mainTop = main.status === "unavailable" ? [] : main.organic.slice(0, depth);
        const secondTop =
          second === null || second.status === "unavailable" ? [] : second.organic.slice(0, depth);

        if (main.status === "unavailable" && (second === null || second.status === "unavailable")) {
          unavailable += 1;
        } else {
          analysed += 1;
        }

        const mainCommercial =
          main.status === "unavailable"
            ? null
            : commerciality({
                top: mainTop,
                ads: Number.isFinite(main.features.ads) ? main.features.ads : null,
              });
        const secondCommercial =
          second === null || second.status === "unavailable"
            ? null
            : commerciality({
                top: secondTop,
                ads: Number.isFinite(second.features.ads) ? second.features.ads : null,
              });
        const commercial =
          mainCommercial === null
            ? secondCommercial
            : mainCommercial;

        const geo: GeoAnalysis | null =
          main.status === "unavailable" || second === null || second.status === "unavailable"
            ? null
            : analyzeGeo(
                mainTop.map((result) => result.url),
                secondTop.map((result) => result.url),
              );

        const combined = [...mainTop, ...secondTop];
        rows.push({
          phrase,
          keywordId: keywordIdByPhrase.get(phrase.toLowerCase()) ?? null,
          intent: classifyIntent(phrase),
          commerciality: commercial?.score ?? null,
          commercialShare: commercial?.commercialShare ?? null,
          competition: geo?.competition ?? null,
          competitionLevel: geo?.level ?? null,
          overlap: geo?.overlap ?? null,
          geoDependence: geo?.geoDependence ?? null,
          localization: geo?.localization ?? null,
          themeWords: themeWords(combined),
          frequency: null,
          regions: regionStates,
        });
      }

      if (unavailable === rows.length) {
        throw new JobError(
          "source_unavailable",
          rows[0]?.regions[0]?.error ?? "query_analysis: выдача недоступна по всем фразам",
        );
      }

      const frequencyRows: WordstatFrequencyRow[] = await store.listWordstatFrequencies({
        phrases,
        region,
      });
      const frequencyByPhrase = bestFrequencies(frequencyRows);
      for (const row of rows) {
        row.frequency = frequencyByPhrase.get(row.phrase.trim().toLowerCase()) ?? null;
      }

      const checkedAt = options.now?.() ?? new Date();
      const metricRows: QueryMetricRecord[] = rows
        .filter((row): row is QueryAnalysisRow & { keywordId: string } => row.keywordId !== null)
        .map((row) => ({
          keywordId: row.keywordId,
          region,
          intent: row.intent === "unknown" ? null : row.intent,
          geoDependence: row.geoDependence,
          localization: row.localization,
          commerciality: row.commerciality,
          competition: row.competition,
          themeWords: row.themeWords.map((word) => word.lemma),
          checkedAt,
        }));
      const persisted = await store.saveQueryMetrics(metricRows);

      const notes: string[] = [
        "интент — эвристика по маркерам фразы; LLM-fallback не используется",
        "конкурентность и геозависимость — overlap TOP-10 двух регионов (§17.2)",
      ];
      if (!compareRegion) {
        notes.push(
          "compareRegion не задан: конкурентность, геозависимость и локализация = null (нужна вторая выдача)",
        );
      }
      if (unavailable > 0) {
        notes.push(`выдача недоступна по ${unavailable} из ${rows.length} фраз`);
      }
      if (cached > 0) {
        notes.push(`из кэша 24ч взято выдач: ${cached} из ${requested}`);
      }
      if (frequencyByPhrase.size === 0) {
        notes.push("частот Wordstat нет: поле frequency = null");
      }
      notes.push("сезонность не считается: динамики Wordstat по месяцам в системе нет");
      if (!keywordSetId) {
        notes.push("keywordSetId не задан: query_metrics не пишутся (нет связи с keywords)");
      } else if (persisted < rows.length) {
        notes.push(
          `${rows.length - persisted} фраз не найдены в наборе — метрики по ним только в отчёте`,
        );
      }

      const report: QueryAnalysisReport = {
        checkedAt: checkedAt.toISOString(),
        projectId,
        keywordSetId,
        region,
        compareRegion,
        device,
        engine,
        depth,
        phrases: rows.length,
        analysed,
        unavailable,
        cached,
        seasonality: null,
        persisted,
        rows,
        notes,
      };
      await store.updateRunManifest(ctx.job.runId, { queryAnalysis: report });

      ctx.log.info("query analysis finished", {
        phrases: rows.length,
        analysed,
        unavailable,
        cached,
        persisted,
      });

      return {
        completeness: requested === 0 ? 0 : succeeded / requested,
      };
    },
  };
}
