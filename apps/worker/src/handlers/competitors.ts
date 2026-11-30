import { createHash } from "node:crypto";
import { JobError, normalizeHostname, registrableDomain } from "@seo/shared";
import type { SerpOrganicResult } from "@seo/serp";
import type { CompetitorCandidateRecord } from "@seo/db";
import {
  SERP_LIMITS,
  buildSerpTargets,
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpUnitReport,
} from "./serp-core";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-04 «Конкуренты: discovery + близость + SoV» (§17.14).
 *
 * Одна unit-джоба = весь discovery по списку фраз. Разбивать по фразам нельзя:
 * `queries_seen`, `top3/10/50`, `V(d)`, SoV и Jaccard считаются по объединению
 * фраз, и параллельные unit-джобы писали бы частичные агрегаты друг поверх
 * друга (порядок и гонки меняли бы SoV).
 *
 * Метрики:
 *  - `V(d) = Σ_q freq_q × w(pos)`, `w = 1/log2(pos+1)`; частот Wordstat в этом
 *    прогоне нет, поэтому `freq_q = 1` и в отчёт идёт пометка (§17.14);
 *  - `SoV = V / ΣV` по всем найденным доменам;
 *  - `closeness = Jaccard(Q_us, Q_comp)` — совпадение множеств запросов;
 *  - `co_visibility` — доля наших запросов, где конкурент тоже в выдаче;
 *  - `direct_competitor = commercial ∧ closeness ≥ 0.15`.
 *
 * No-auto-track: `competitor_candidates.status` всегда остаётся `candidate`;
 * в `project_competitors` попадает только подтверждение человеком. Discovery
 * никогда не повышает статус сам.
 */

export const DISCOVERY_LIMITS = {
  /** Порог кандидата: домен должен встретиться минимум в двух фразах. */
  candidateThreshold: 2,
  /** Порог близости для direct_competitor. */
  closenessThreshold: 0.15,
  /** Сколько запросов максимум обрабатывает одна unit-джоба. */
  maxQueries: 1_000,
} as const;

export interface SiteTypeVerdict {
  siteType: "aggregator" | "marketplace" | "informational" | "service" | "shop" | "unknown";
  commercial: boolean;
}

/**
 * Порядок правил важен: агрегатор/маркетплейс определяются раньше магазина,
 * иначе «сравнение цен с доставкой» стало бы магазином. Классификация — по
 * заголовку/сниппету выдачи (краула конкурентов в этом инструменте нет),
 * поэтому неизвестное честно остаётся `unknown`.
 */
const SITE_TYPE_RULES: ReadonlyArray<{ type: SiteTypeVerdict["siteType"]; pattern: RegExp }> = [
  {
    type: "aggregator",
    pattern: /(объявлени|сравнени[ея] цен|каталог организац|отзывы о|рейтинг)/iu,
  },
  { type: "marketplace", pattern: /(маркетплейс|интернет-магазин|marketplace)/iu },
  { type: "informational", pattern: /(что такое|справочник|документаци|энциклопед|wiki)/iu },
  { type: "service", pattern: /(услуг|под ключ|заказать|на заказ)/iu },
  { type: "shop", pattern: /(купить|в корзину|доставка|цена|₽|руб)/iu },
];

export function classifySiteType(text: string): SiteTypeVerdict {
  if (!text.trim()) return { siteType: "unknown", commercial: false };
  for (const rule of SITE_TYPE_RULES) {
    if (rule.pattern.test(text)) {
      return {
        siteType: rule.type,
        commercial: rule.type !== "informational",
      };
    }
  }
  return { siteType: "unknown", commercial: false };
}

/** Вес позиции §17.14: w = 1/log2(pos+1). Позиция 1-based. */
export function weightForPosition(position: number): number {
  if (!Number.isFinite(position) || position < 1) return 0;
  return 1 / Math.log2(position + 1);
}

/** Jaccard по множествам запросов; пустое объединение — 0, а не NaN. */
export function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  let intersection = 0;
  for (const value of left) if (right.has(value)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface QueryOrganicSnapshot {
  query: string;
  organic: readonly SerpOrganicResult[];
}

export interface CompetitorCandidate {
  domain: string;
  queriesSeen: number;
  top3Count: number;
  top10Count: number;
  top50Count: number;
  weightedVisibility: number;
  sov: number;
  closeness: number;
  coVisibility: number;
  siteType: SiteTypeVerdict["siteType"];
  directCompetitor: boolean;
  /** Лучшая позиция среди всех фраз. */
  bestPosition: number;
  queries: string[];
  urls: string[];
}

export interface DiscoveryAggregate {
  /** Домен проекта (наш). */
  ourDomain: string;
  /** Запросы, где мы вообще есть в выдаче. */
  ourQueries: string[];
  candidates: CompetitorCandidate[];
  /** Домены ниже порога `queries_seen` — в БД не пишутся, но видны в отчёте. */
  belowThreshold: CompetitorCandidate[];
  totalVisibility: number;
}

function domainOf(result: SerpOrganicResult): string | null {
  if (result.domain) return result.domain;
  if (!result.host) return null;
  try {
    return registrableDomain(normalizeHostname(result.host));
  } catch {
    return null;
  }
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Агрегирует organic по всем фразам. Наш домен в кандидаты не попадает:
 * он нужен только как база для `closeness`/`co_visibility`.
 */
export function aggregateCompetitors(
  snapshots: readonly QueryOrganicSnapshot[],
  ourDomain: string,
): DiscoveryAggregate {
  const ourKey = registrableDomain(ourDomain) ?? ourDomain.toLowerCase();
  const ourQueries = new Set<string>();

  interface Accumulator {
    queries: Map<string, number>;
    urls: Set<string>;
    texts: string[];
  }
  const byDomain = new Map<string, Accumulator>();

  for (const snapshot of snapshots) {
    for (const result of snapshot.organic) {
      const domain = domainOf(result);
      if (!domain) continue;
      if (domain === ourKey) {
        ourQueries.add(snapshot.query);
        continue;
      }
      const entry: Accumulator =
        byDomain.get(domain) ?? { queries: new Map<string, number>(), urls: new Set<string>(), texts: [] };
      const previous = entry.queries.get(snapshot.query);
      if (previous === undefined || result.position < previous) {
        entry.queries.set(snapshot.query, result.position);
      }
      entry.urls.add(result.url);
      const text = [result.title, result.snippet].filter(Boolean).join(" ");
      if (text) entry.texts.push(text);
      byDomain.set(domain, entry);
    }
  }

  const scored: CompetitorCandidate[] = [];
  let totalVisibility = 0;
  for (const [domain, entry] of byDomain) {
    const positions = [...entry.queries.values()];
    const weightedVisibility = positions.reduce((sum, position) => sum + weightForPosition(position), 0);
    totalVisibility += weightedVisibility;
    const compQueries = new Set(entry.queries.keys());
    let shared = 0;
    for (const query of compQueries) if (ourQueries.has(query)) shared += 1;
    const verdict = classifySiteType(entry.texts.join(" "));
    const closeness = jaccard(ourQueries, compQueries);
    scored.push({
      domain,
      queriesSeen: compQueries.size,
      top3Count: positions.filter((position) => position <= 3).length,
      top10Count: positions.filter((position) => position <= 10).length,
      top50Count: positions.filter((position) => position <= 50).length,
      weightedVisibility: round(weightedVisibility),
      sov: 0,
      closeness: round(closeness),
      coVisibility: round(ourQueries.size === 0 ? 0 : shared / ourQueries.size),
      siteType: verdict.siteType,
      directCompetitor: verdict.commercial && closeness >= DISCOVERY_LIMITS.closenessThreshold,
      bestPosition: Math.min(...positions),
      queries: [...compQueries],
      urls: [...entry.urls],
    });
  }

  for (const candidate of scored) {
    candidate.sov = totalVisibility === 0 ? 0 : round(candidate.weightedVisibility / totalVisibility);
  }

  scored.sort(
    (left, right) =>
      right.weightedVisibility - left.weightedVisibility ||
      right.queriesSeen - left.queriesSeen ||
      left.domain.localeCompare(right.domain),
  );

  return {
    ourDomain: ourKey,
    ourQueries: [...ourQueries],
    candidates: scored.filter(
      (candidate) => candidate.queriesSeen >= DISCOVERY_LIMITS.candidateThreshold,
    ),
    belowThreshold: scored.filter(
      (candidate) => candidate.queriesSeen < DISCOVERY_LIMITS.candidateThreshold,
    ),
    totalVisibility: round(totalVisibility),
  };
}

export interface CompetitorContentGap {
  query: string;
  competitorDomains: string[];
  urls: string[];
  bestPosition: number;
  confidence: number;
  recommendedAction: string;
}

export interface CompetitorGapReport {
  confirmed: CompetitorContentGap[];
  candidates: CompetitorContentGap[];
  notes: string[];
}

function comparableDomain(value: string): string {
  try {
    const host = value.includes("://") ? new URL(value).hostname : value;
    return registrableDomain(normalizeHostname(host)) ?? normalizeHostname(host);
  } catch {
    return value.toLowerCase().replace(/^www\./, "");
  }
}

/**
 * Content gaps are derived from SERP evidence only. A gap is confirmed when a
 * human-tracked competitor ranks in Top-10 and our domain is absent or below
 * Top-10. Untracked domains remain candidates and never change DB status.
 */
export function analyzeCompetitorContentGaps(
  snapshots: readonly QueryOrganicSnapshot[],
  ourDomain: string,
  trackedDomains: readonly string[],
): CompetitorGapReport {
  const ourKey = comparableDomain(ourDomain);
  const tracked = new Set(trackedDomains.map(comparableDomain));
  const confirmed: CompetitorContentGap[] = [];
  const candidates: CompetitorContentGap[] = [];

  for (const snapshot of snapshots) {
    const ourPositions = snapshot.organic
      .map((result) => ({ domain: domainOf(result), position: result.position }))
      .filter((entry) => entry.domain === ourKey)
      .map((entry) => entry.position);
    const ourBest = ourPositions.length > 0 ? Math.min(...ourPositions) : null;
    if (ourBest !== null && ourBest <= 10) continue;

    const trackedResults = snapshot.organic.filter((result) => {
      const domain = domainOf(result);
      return domain !== null && domain !== ourKey && tracked.has(domain) && result.position <= 10;
    });
    const otherResults = snapshot.organic.filter((result) => {
      const domain = domainOf(result);
      return domain !== null && domain !== ourKey && !tracked.has(domain) && result.position <= 10;
    });
    const source = trackedResults.length > 0 ? trackedResults : otherResults;
    if (source.length === 0) continue;

    const bestPosition = Math.min(...source.map((result) => result.position));
    const gap: CompetitorContentGap = {
      query: snapshot.query,
      competitorDomains: [...new Set(source.map((result) => domainOf(result)!))].sort(),
      urls: [...new Set(source.map((result) => result.url))].slice(0, 5),
      bestPosition,
      confidence: trackedResults.length > 0 ? (bestPosition <= 3 ? 0.9 : 0.75) : 0.5,
      recommendedAction: "Создать или обновить страницу под запрос",
    };
    if (trackedResults.length > 0) confirmed.push(gap);
    else candidates.push(gap);
  }

  const sort = (left: CompetitorContentGap, right: CompetitorContentGap): number =>
    right.confidence - left.confidence
    || left.bestPosition - right.bestPosition
    || left.query.localeCompare(right.query);
  confirmed.sort(sort);
  candidates.sort(sort);

  return {
    confirmed,
    candidates,
    notes: candidates.length > 0 && tracked.size === 0
      ? ["Нет human-confirmed tracked domains: все content gaps остаются кандидатами."]
      : [],
  };
}

export interface CompetitorDiscoveryReport {
  checkedAt: string;
  ourDomain: string;
  queries: number;
  /** Фразы, по которым выдача реально получена. */
  queriesChecked: number;
  unavailable: number;
  source: "serp_discovery";
  method: string;
  provider: string;
  cached: number;
  candidateThreshold: number;
  closenessThreshold: number;
  /** Частот не было: вес каждой фразы = 1 (§17.14). */
  frequencyWeight: 1;
  totalVisibility: number;
  ourQueries: string[];
  candidates: CompetitorCandidate[];
  belowThreshold: CompetitorCandidate[];
  contentGaps: CompetitorGapReport;
  /** Подтверждённые человеком конкуренты (в candidate-статус не переходят). */
  tracked: Array<{ domain: string; name: string | null; siteType: string | null }>;
  trackedSetHash: string | null;
  notes: string[];
  error: string | null;
}

function trackedSetHash(domains: readonly string[]): string | null {
  if (domains.length === 0) return null;
  return createHash("sha256")
    .update([...domains].sort().join("\n"))
    .digest("hex");
}

function toCandidateRecord(
  projectId: string,
  runId: string,
  candidate: CompetitorCandidate,
): CompetitorCandidateRecord {
  return {
    projectId,
    domain: candidate.domain,
    source: "serp_discovery",
    queriesSeen: candidate.queriesSeen,
    top3Count: candidate.top3Count,
    top10Count: candidate.top10Count,
    top50Count: candidate.top50Count,
    weightedVisibility: candidate.weightedVisibility,
    sov: candidate.sov,
    closeness: candidate.closeness,
    coVisibility: candidate.coVisibility,
    siteType: candidate.siteType,
    directCompetitor: candidate.directCompetitor,
    runId,
  };
}

export function createCompetitorDiscoveryHandler(
  store: DomainStore,
  options: SerpHandlerOptions = {},
): JobHandler {
  return {
    id: "competitor-discovery",
    kinds: ["competitor_discovery"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser" && !options.fixtures) {
        throw new JobError(
          "engine_unavailable",
          "competitor_discovery: сбор через браузер (Playwright) ещё не реализован — нужен method=cloud",
        );
      }

      const projectId = ctx.job.payload.projectId;
      if (typeof projectId !== "string" || projectId.trim().length === 0) {
        throw new JobError("validation", "competitor_discovery: payload.projectId обязателен");
      }

      const targets = await buildSerpTargets(ctx, store, options);
      if (targets.length > DISCOVERY_LIMITS.maxQueries) {
        throw new JobError(
          "validation",
          `competitor_discovery: слишком много фраз (${targets.length} > ${DISCOVERY_LIMITS.maxQueries})`,
        );
      }

      const ourDomain = targets[0]?.domain;
      if (!ourDomain) {
        throw new JobError(
          "validation",
          "competitor_discovery: нужен домен проекта или payload.domain",
        );
      }

      const reports: SerpUnitReport[] = [];
      const snapshots: QueryOrganicSnapshot[] = [];
      const date = (options.now?.() ?? new Date()).toISOString().slice(0, 10);

      for (const target of targets) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "competitor_discovery aborted between queries");
        }
        const report = await collectSerpTarget(ctx, store, target, options);
        reports.push(report);
        if (report.status !== "unavailable") {
          snapshots.push({ query: report.query, organic: report.organic });
        }
      }

      const unavailable = reports.filter((report) => report.status === "unavailable").length;
      const aggregate = aggregateCompetitors(snapshots, ourDomain);
      const tracked = await store.listProjectCompetitors(projectId);
      const contentGaps = analyzeCompetitorContentGaps(snapshots, ourDomain, tracked.map((entry) => entry.domain));
      const notes: string[] = [
        "частот Wordstat в прогоне нет: вес каждой фразы = 1 (§17.14)",
        "site_type определён по заголовку/сниппету выдачи, без краула конкурентов",
        `кандидатом считается домен с queries_seen ≥ ${DISCOVERY_LIMITS.candidateThreshold}`,
        "кандидат не становится tracked автоматически — подтверждение человеком",
      ];
      if (aggregate.ourQueries.length === 0) {
        notes.push(`наш домен ${aggregate.ourDomain} не найден ни в одной фразе — closeness = 0`);
      }
      if (unavailable > 0) {
        notes.push(`выдача недоступна по ${unavailable} из ${reports.length} фраз`);
      }

      const report: CompetitorDiscoveryReport = {
        checkedAt: (options.now?.() ?? new Date()).toISOString(),
        ourDomain: aggregate.ourDomain,
        queries: reports.length,
        queriesChecked: snapshots.length,
        unavailable,
        source: "serp_discovery",
        method: reports[0]?.method ?? "cloud",
        provider: reports[0]?.provider ?? "-",
        cached: reports.filter((entry) => entry.cached).length,
        candidateThreshold: DISCOVERY_LIMITS.candidateThreshold,
        closenessThreshold: DISCOVERY_LIMITS.closenessThreshold,
        frequencyWeight: 1,
        totalVisibility: aggregate.totalVisibility,
        ourQueries: aggregate.ourQueries,
        candidates: aggregate.candidates,
        belowThreshold: aggregate.belowThreshold,
        contentGaps,
        tracked,
        trackedSetHash: trackedSetHash(tracked.map((entry) => entry.domain)),
        notes,
        error: unavailable === reports.length && reports.length > 0
          ? (reports[0]?.error ?? "выдача недоступна")
          : null,
      };

      if (snapshots.length > 0) {
        const positionRecords = snapshots.flatMap((snapshot) =>
          snapshot.organic
            .map((result) => {
              const domain = domainOf(result);
              if (!domain || domain === aggregate.ourDomain) return null;
              const target = targets.find((entry) => entry.query === snapshot.query);
              return {
                phrase: snapshot.query,
                region: target?.region ?? "213",
                device: target?.device ?? "desktop",
                engine: target?.engine ?? "yandex",
                date,
                competitorDomain: domain,
                position: result.position,
                url: result.url,
              };
            })
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
        );
        if (positionRecords.length > 0) {
          await store.saveDiscoveryPositions({ projectId, records: positionRecords });
        }
        if (aggregate.candidates.length > 0) {
          await store.upsertCompetitorCandidates(
            aggregate.candidates.map((candidate) =>
              toCandidateRecord(projectId, ctx.job.runId, candidate),
            ),
          );
        }
        await store.saveCompetitorSnapshot({
          projectId,
          date,
          region: targets[0]?.region ?? null,
          device: targets[0]?.device ?? null,
          trackedSetHash: report.trackedSetHash,
          data: {
            ourDomain: aggregate.ourDomain,
            queries: reports.length,
            queriesChecked: snapshots.length,
            totalVisibility: aggregate.totalVisibility,
            candidates: aggregate.candidates.map((candidate) => ({
              domain: candidate.domain,
              sov: candidate.sov,
              weightedVisibility: candidate.weightedVisibility,
              queriesSeen: candidate.queriesSeen,
              closeness: candidate.closeness,
              directCompetitor: candidate.directCompetitor,
            })),
            contentGaps,
            tracked: tracked.map((entry) => entry.domain),
            frequencyWeight: 1,
          },
        });
      }

      await store.updateRunManifest(ctx.job.runId, { competitors: report });

      ctx.log.info("competitor discovery finished", {
        queries: reports.length,
        candidates: aggregate.candidates.length,
        belowThreshold: aggregate.belowThreshold.length,
        tracked: tracked.length,
        unavailable,
      });

      if (report.error !== null) {
        throw new JobError("source_unavailable", report.error);
      }

      return {
        completeness:
          reports.length === 0 ? 0 : (reports.length - unavailable) / reports.length,
      };
    },
  };
}

/** Пределы для UI/отчёта. */
export const DISCOVERY_INFO = {
  candidateThreshold: DISCOVERY_LIMITS.candidateThreshold,
  closenessThreshold: DISCOVERY_LIMITS.closenessThreshold,
  maxQueries: DISCOVERY_LIMITS.maxQueries,
  cacheTtlMs: SERP_LIMITS.cacheTtlMs,
} as const;
