import type { RuleFinding } from "../helpers/rule-finding";
import {
  evaluateTextFlags,
  type TextFlags,
  type TextMetrics,
  type TextThresholds,
} from "../text/metrics";

/**
 * F-T2-11 «Оценка качества оптимизации (URL×запрос)» (§17.13 + §17.11/12).
 *
 * Скор собирается из двух частей:
 *   1) релевантность — покрытие запроса в Title/H1/H2/body и текстовые метрики
 *      §17.11. Когда есть медиана ТОП, покрытие/объём/длина сравниваются с ней;
 *      без медианы работают абсолютные пороги (§17.13: «без ТОП — абсолютные
 *      пороги с пометкой»);
 *   2) техника — те же 14 правил §17.22. Каждое сработавшее правило даёт
 *      штраф, поэтому per-page скор учитывает и «правила», и сравнение с ТОП.
 *
 * Все формулы и веса зафиксированы здесь и покрыты golden-тестами. Пороговые
 * значения (длина Title, вода, тошнота, заспамленность) приходят из
 * `scoring_config.thresholds`; в модуле нет «подкрутки» под конкретный сайт.
 */

export const OPTIMIZATION_SCORE_VERSION = "1.0.0";

export const OPTIMIZATION_LIMITS = {
  maxPairs: 500,
  topN: 10,
  /** Верхняя граница страниц конкурентов, которые реально скачиваются. */
  maxMedianPages: 1_000,
  concurrency: 3,
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
} as const;

export const OPTIMIZATION_WEIGHTS = {
  title: 0.32,
  h1: 0.22,
  h2: 0.16,
  body: 0.3,
} as const;

export const OPTIMIZATION_RULE_PENALTY = {
  critical: 10,
  warning: 4,
  info: 1,
  max: 40,
} as const;

export const OPTIMIZATION_BLEND = {
  relevance: 0.7,
  technical: 0.3,
} as const;

export type OptimizationZone = "title" | "h1" | "h2" | "body";

export interface OptimizationZoneStats {
  /** Леммы запроса без стоп-слов. */
  lemmas: readonly string[];
  /** Доля лемм запроса, найденных в зоне, [0..1]. */
  coverage: Record<OptimizationZone, number>;
  /** Полное вхождение фразы в зоне. */
  phraseMatch: Record<OptimizationZone, boolean>;
  /** Вхождения лемм запроса на 100 лемм зоны. */
  densityPct: Record<OptimizationZone, number>;
}

export interface OptimizationPage {
  title: string | null;
  titlePx: number | null;
  h1Count: number;
  h2Count: number;
  words: number;
  metrics: TextMetrics;
}

export interface OptimizationMedians {
  /** Сколько страниц ТОП реально прочитано. */
  documents: number;
  titlePx: number | null;
  words: number | null;
  h1Count: number | null;
  h2Count: number | null;
  titleCoverage: number | null;
  h1Coverage: number | null;
  h2Coverage: number | null;
  bodyCoverage: number | null;
  densityPct: number | null;
}

export interface OptimizationCheck {
  id: string;
  label: string;
  weight: number;
  /** Оценка проверки [0..1]. */
  score: number;
  value: number | string | boolean | null;
  target: number | string | boolean | null;
  source: "absolute" | "serp_median";
}

export interface OptimizationComponent {
  id: OptimizationZone;
  weight: number;
  score: number;
  checks: OptimizationCheck[];
}

export interface OptimizationRecommendation {
  id: string;
  component: OptimizationZone;
  message: string;
  /** Чем больше, тем выше приоритет: вес компонента × вес проверки × дефицит. */
  impact: number;
}

export interface OptimizationResult {
  value: number;
  relevance: number;
  technical: number;
  rulePenalty: number;
  components: OptimizationComponent[];
  recommendations: OptimizationRecommendation[];
  flags: TextFlags;
  version: string;
}

export interface OptimizationThresholds extends TextThresholds {
  /** Порог плотности запроса в body, % (F-T1-09). */
  zoneDensityMax?: number;
  /** Ширина Title в пикселях из `scoring_config.thresholds`. */
  titleMinPx?: number;
  titleMaxPx?: number;
}

export interface OptimizationInput {
  page: OptimizationPage;
  zones: OptimizationZoneStats;
  medians: OptimizationMedians | null;
  thresholds: OptimizationThresholds;
  /** Сработавшие правила §17.22 для этой страницы. */
  ruleFindings: readonly RuleFinding[];
}

const RECOMMENDATION_MESSAGES: Readonly<Record<string, string>> = {
  title_present: "Добавьте Title: без него запрос не попадает в сниппет.",
  title_query: "Включите леммы запроса в Title.",
  title_phrase: "Добавьте точное вхождение запроса в Title.",
  title_length: "Приведите длину Title к диапазону или медиане ТОП.",
  h1_present: "Оставьте ровно один H1.",
  h1_query: "Включите леммы запроса в H1.",
  h1_phrase: "Добавьте точное вхождение запроса в H1.",
  h2_present: "Добавьте подзаголовки H2.",
  h2_query: "Распределите леммы запроса по H2.",
  h2_count: "Приведите число H2 к медиане ТОП.",
  body_query: "Добавьте леммы запроса в текст страницы.",
  body_volume: "Приведите объём текста к медиане ТОП.",
  body_density: "Снизьте плотность запроса — это признак переоптимизации.",
  body_wateriness: "Сократите воду: доля стоп-слов выше порога.",
  body_nausea: "Снизьте тошноту: слишком частые повторы лемм.",
  body_spam: "Снизьте заспамленность: повторы сверх нормы.",
  body_uniqueness: "Повысьте внутреннюю уникальность текста.",
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Покрытие против медианы: догнать/перегнать ТОП = 1, иначе доля от медианы. */
function coverageScore(ours: number, median: number | null): number {
  const own = clamp01(ours);
  if (median === null || median <= 0) return own;
  if (own >= median) return 1;
  return clamp01(own / median);
}

/** Симметричная близость через log2: совпадение = 1, отличие в 4 раза = 0. */
function closeness(value: number | null, target: number | null): number | null {
  if (value === null || target === null || target <= 0 || value < 0) return null;
  if (value === target) return 1;
  const ratio = value === 0 ? 0 : value / target;
  if (ratio === 0) return 0;
  return clamp01(1 - Math.abs(Math.log2(ratio)) / 2);
}

/** Абсолютный диапазон: внутри = 1, в пределах 20% = 0.5, дальше = 0. */
function rangeScore(value: number | null, min: number, max: number): number {
  if (value === null) return 0;
  if (value >= min && value <= max) return 1;
  const lower = min * 0.8;
  const upper = max * 1.2;
  if (value >= lower && value <= upper) return 0.5;
  return 0;
}

function volumeScore(words: number, minWords: number): number {
  if (words >= minWords) return 1;
  if (words <= 0) return 0;
  return clamp01(words / minWords);
}

function densityScore(density: number, maxPct: number, median: number | null): number {
  const absolute = density <= maxPct ? 1 : clamp01(1 - (density - maxPct) / Math.max(maxPct, 0.01));
  if (median === null || median <= 0 || density <= median) return absolute;
  const versusMedian = clamp01(1 - (density - median) / Math.max(median, 0.01));
  return Math.min(absolute, versusMedian);
}

function h1PresenceScore(h1Count: number): number {
  if (h1Count === 1) return 1;
  if (h1Count > 1) return 0.5;
  return 0;
}

function h2CountScore(h2Count: number, median: number | null): { score: number; source: "absolute" | "serp_median" } {
  if (median !== null && median > 0) {
    return { score: closeness(h2Count, median) ?? 0, source: "serp_median" };
  }
  if (h2Count >= 3) return { score: 1, source: "absolute" };
  if (h2Count === 2) return { score: 0.7, source: "absolute" };
  if (h2Count === 1) return { score: 0.4, source: "absolute" };
  return { score: 0, source: "absolute" };
}

function check(
  id: string,
  label: string,
  weight: number,
  score: number,
  value: OptimizationCheck["value"],
  target: OptimizationCheck["value"],
  source: OptimizationCheck["source"],
): OptimizationCheck {
  return { id, label, weight, score: round4(clamp01(score)), value, target, source };
}

function component(
  id: OptimizationZone,
  weight: number,
  checks: readonly OptimizationCheck[],
): OptimizationComponent {
  const totalWeight = checks.reduce((sum, entry) => sum + entry.weight, 0);
  const score =
    totalWeight > 0
      ? checks.reduce((sum, entry) => sum + entry.score * entry.weight, 0) / totalWeight
      : 0;
  return { id, weight, score: round4(score), checks: [...checks] };
}

function titleComponent(input: OptimizationInput): OptimizationComponent {
  const { page, zones, medians, thresholds } = input;
  const median = medians?.titlePx ?? null;
  const minPx = thresholds.titleMinPx ?? 200;
  const maxPx = thresholds.titleMaxPx ?? 580;

  const absoluteLength = rangeScore(page.titlePx, minPx, maxPx);
  const medianLength = median === null ? null : closeness(page.titlePx, median);
  const lengthScore =
    medianLength === null ? absoluteLength : (absoluteLength + medianLength) / 2;

  return component("title", OPTIMIZATION_WEIGHTS.title, [
    check(
      "title_present",
      "Title заполнен",
      0.2,
      page.title ? 1 : 0,
      Boolean(page.title),
      true,
      "absolute",
    ),
    check(
      "title_query",
      "Леммы запроса в Title",
      0.35,
      coverageScore(zones.coverage.title, medians?.titleCoverage ?? null),
      round2(zones.coverage.title),
      medians?.titleCoverage ?? 1,
      medians?.titleCoverage === null || medians?.titleCoverage === undefined
        ? "absolute"
        : "serp_median",
    ),
    check(
      "title_phrase",
      "Точное вхождение запроса в Title",
      0.15,
      zones.phraseMatch.title ? 1 : 0,
      zones.phraseMatch.title,
      true,
      "absolute",
    ),
    check(
      "title_length",
      "Длина Title",
      0.3,
      lengthScore,
      page.titlePx,
      median ?? `${minPx}–${maxPx} px`,
      median === null ? "absolute" : "serp_median",
    ),
  ]);
}

function h1Component(input: OptimizationInput): OptimizationComponent {
  const { page, zones, medians } = input;
  return component("h1", OPTIMIZATION_WEIGHTS.h1, [
    check(
      "h1_present",
      "Ровно один H1",
      0.35,
      h1PresenceScore(page.h1Count),
      page.h1Count,
      1,
      "absolute",
    ),
    check(
      "h1_query",
      "Леммы запроса в H1",
      0.45,
      coverageScore(zones.coverage.h1, medians?.h1Coverage ?? null),
      round2(zones.coverage.h1),
      medians?.h1Coverage ?? 1,
      medians?.h1Coverage === null || medians?.h1Coverage === undefined
        ? "absolute"
        : "serp_median",
    ),
    check(
      "h1_phrase",
      "Точное вхождение запроса в H1",
      0.2,
      zones.phraseMatch.h1 ? 1 : 0,
      zones.phraseMatch.h1,
      true,
      "absolute",
    ),
  ]);
}

function h2Component(input: OptimizationInput): OptimizationComponent {
  const { page, zones, medians } = input;
  const count = h2CountScore(page.h2Count, medians?.h2Count ?? null);
  return component("h2", OPTIMIZATION_WEIGHTS.h2, [
    check(
      "h2_present",
      "Подзаголовки H2 есть",
      0.2,
      page.h2Count > 0 ? 1 : 0,
      page.h2Count,
      "≥ 1",
      "absolute",
    ),
    check(
      "h2_query",
      "Леммы запроса в H2",
      0.5,
      coverageScore(zones.coverage.h2, medians?.h2Coverage ?? null),
      round2(zones.coverage.h2),
      medians?.h2Coverage ?? 1,
      medians?.h2Coverage === null || medians?.h2Coverage === undefined
        ? "absolute"
        : "serp_median",
    ),
    check(
      "h2_count",
      "Число H2",
      0.3,
      count.score,
      page.h2Count,
      medians?.h2Count ?? "≥ 3",
      count.source,
    ),
  ]);
}

function bodyComponent(input: OptimizationInput): OptimizationComponent {
  const { page, zones, medians, thresholds } = input;
  const flags = evaluateTextFlags(page.metrics, thresholds);
  const medianWords = medians?.words ?? null;
  const volume =
    medianWords === null
      ? volumeScore(page.words, 300)
      : (closeness(page.words, medianWords) ?? 0);
  const densityMax = thresholds.zoneDensityMax ?? 5;

  return component("body", OPTIMIZATION_WEIGHTS.body, [
    check(
      "body_query",
      "Леммы запроса в тексте",
      0.3,
      coverageScore(zones.coverage.body, medians?.bodyCoverage ?? null),
      round2(zones.coverage.body),
      medians?.bodyCoverage ?? 1,
      medians?.bodyCoverage === null || medians?.bodyCoverage === undefined
        ? "absolute"
        : "serp_median",
    ),
    check(
      "body_volume",
      "Объём текста",
      0.2,
      volume,
      page.words,
      medianWords ?? "≥ 300 слов",
      medianWords === null ? "absolute" : "serp_median",
    ),
    check(
      "body_density",
      "Плотность запроса",
      0.15,
      densityScore(zones.densityPct.body, densityMax, medians?.densityPct ?? null),
      round2(zones.densityPct.body),
      medians?.densityPct ?? `≤ ${densityMax}%`,
      medians?.densityPct === null || medians?.densityPct === undefined
        ? "absolute"
        : "serp_median",
    ),
    check("body_wateriness", "Водность", 0.1, flags.waterinessHigh ? 0 : 1, flags.waterinessHigh, false, "absolute"),
    check(
      "body_nausea",
      "Тошнота",
      0.1,
      flags.nauseaHigh || flags.academicNauseaHigh ? 0 : 1,
      flags.nauseaHigh || flags.academicNauseaHigh,
      false,
      "absolute",
    ),
    check("body_spam", "Заспамленность", 0.1, flags.spamminessHigh ? 0 : 1, flags.spamminessHigh, false, "absolute"),
    check(
      "body_uniqueness",
      "Внутренняя уникальность",
      0.05,
      flags.lowUniqueness ? 0 : 1,
      round4(page.metrics.internalUniqueness),
      thresholds.minInternalUniqueness,
      "absolute",
    ),
  ]);
}

function rulePenaltyOf(findings: readonly RuleFinding[]): number {
  let penalty = 0;
  for (const finding of findings) {
    penalty += OPTIMIZATION_RULE_PENALTY[finding.severity];
  }
  return Math.min(OPTIMIZATION_RULE_PENALTY.max, penalty);
}

function recommendationsOf(components: readonly OptimizationComponent[]): OptimizationRecommendation[] {
  const recommendations: OptimizationRecommendation[] = [];
  for (const entry of components) {
    const totalWeight = entry.checks.reduce((sum, item) => sum + item.weight, 0);
    for (const item of entry.checks) {
      if (item.score >= 0.999) continue;
      const message = RECOMMENDATION_MESSAGES[item.id];
      if (!message) continue;
      const share = totalWeight > 0 ? item.weight / totalWeight : 0;
      recommendations.push({
        id: item.id,
        component: entry.id,
        message,
        impact: round2(entry.weight * share * (1 - item.score) * 100),
      });
    }
  }
  return recommendations.sort((left, right) => right.impact - left.impact || left.id.localeCompare(right.id));
}

export function scoreOptimization(input: OptimizationInput): OptimizationResult {
  const flags = evaluateTextFlags(input.page.metrics, input.thresholds);
  const components = [
    titleComponent(input),
    h1Component(input),
    h2Component(input),
    bodyComponent(input),
  ];

  const relevance = round2(
    components.reduce((sum, entry) => sum + entry.score * entry.weight, 0) * 100,
  );
  const rulePenalty = rulePenaltyOf(input.ruleFindings);
  const technical = Math.max(0, 100 - rulePenalty);
  const value = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        relevance * OPTIMIZATION_BLEND.relevance + technical * OPTIMIZATION_BLEND.technical,
      ),
    ),
  );

  return {
    value,
    relevance,
    technical,
    rulePenalty,
    components,
    recommendations: recommendationsOf(components),
    flags,
    version: OPTIMIZATION_SCORE_VERSION,
  };
}
