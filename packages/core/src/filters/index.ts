import type { TextMetrics } from "../text/metrics";

/**
 * F-T2-17 §17.4 «Фильтры Яндекса: панель признаков».
 *
 * Модуль ничего не утверждает о применённом фильтре. Он считает признаки
 * (ББ-текст, переоптимизация, падение трафика/показов, выпадение из выдачи,
 * ИКС = 0) и отдаёт вердикт строго в форме «признаки X (уверенность N%)».
 *
 * Честность важнее полноты: если для признака нет данных, он получает статус
 * `unavailable`/`insufficient_data` и НЕ подмешивается в уверенность. Поэтому
 * рядом с `confidence` всегда есть `coverage` — какую долю панели вообще
 * удалось проверить. Без покрытия высокая уверенность была бы выдумкой.
 */

export const FILTERS_VERSION = "1.0.0";

export type FilterSignalId =
  | "text_bb"
  | "overoptimization"
  | "traffic_drop"
  | "traffic_drop_yoy"
  | "impressions_drop"
  | "serp_dropout"
  | "iks_zero";

export type FilterSignalStatus = "triggered" | "clear" | "unavailable" | "insufficient_data";

export interface FilterSignalResult {
  id: FilterSignalId;
  titleRu: string;
  /** Вес признака; сумма весов панели = 1. */
  weight: number;
  status: FilterSignalStatus;
  /** 0..1; null — признак не оценён (нет данных), в уверенность не входит. */
  strength: number | null;
  detail: string;
  value: number | null;
  baseline: number | null;
}

export interface DailyPoint {
  /** `YYYY-MM-DD`. */
  date: string;
  value: number;
}

export interface FilterTextPage {
  url: string;
  title: string | null;
  wordCount: number;
  /** `html lang`, если он есть. */
  lang: string | null;
  /**
   * Доля кириллических букв среди всех букв текста.
   * Метрики §17.11 русскоязычные (стоп-слова, лемматизация), поэтому текст
   * на другом языке ими мерить нельзя: получится ложный «ББ-текст».
   */
  cyrillicShare: number;
  metrics: TextMetrics;
  /**
   * Медиана доли главной леммы в ТОП-10 для запроса страницы.
   * `null` — ТОПа нет, сравнение плотности невозможно.
   */
  topLemmaShare: number | null;
}

/** Русскоязычная страница: по `lang` либо по доле кириллицы в тексте. */
export function isRussianPage(page: FilterTextPage): boolean {
  if (page.lang !== null && page.lang.toLowerCase().startsWith("ru")) return true;
  return page.cyrillicShare >= 0.3;
}

export interface FilterSerpDropout {
  checkedUrls: number;
  droppedUrls: number;
  method: string;
}

/**
 * Пороги панели. Текстовые — те же числа, что у анализатора текста (§17.11),
 * но набор уже: тошнота сюда не входит (см. `textBbSignal`).
 */
export interface FilterThresholds {
  waterMax: number;
  spamMax: number;
  minInternalUniqueness: number;
  /** Порог §17.4: минимум визитов в неделю из Яндекса. */
  minWeeklyVisits: number;
  /** Факт/база ниже этого значения — падение трафика. */
  trafficDropRatio: number;
  /** Факт/прошлый год ниже этого значения — падение год к году. */
  yoyDropRatio: number;
  /** Минимум показов в неделю, иначе сигнал не считаем. */
  minWeeklyImpressions: number;
  /** Факт/база ниже этого значения — падение показов. */
  impressionsDropRatio: number;
  /** Доля страниц с ББ-признаками, при которой сигнал срабатывает. */
  bbPageShare: number;
  /** Доля страниц с переоптимизацией, при которой сигнал срабатывает. */
  overoptPageShare: number;
  /** Во сколько раз плотность главной леммы выше медианы ТОП. */
  overoptFactor: number;
  /** Порог уверенности для вердикта «признаки X». */
  verdictThreshold: number;
  /** Минимальное покрытие панели, иначе вердикт «недостаточно данных». */
  minCoverage: number;
}

export const FILTER_DEFAULT_THRESHOLDS: FilterThresholds = {
  // Текстовые пороги совпадают с анализатором текста (§17.11), чтобы панель
  // не спорила с уже показанными метриками.
  waterMax: 65,
  spamMax: 60,
  minInternalUniqueness: 0.7,
  /** Порог §17.4: минимум визитов в неделю из Яндекса. */
  minWeeklyVisits: 100,
  trafficDropRatio: 0.6,
  yoyDropRatio: 0.5,
  minWeeklyImpressions: 100,
  impressionsDropRatio: 0.5,
  bbPageShare: 0.3,
  overoptPageShare: 0.3,
  overoptFactor: 1.5,
  verdictThreshold: 0.5,
  minCoverage: 0.4,
};

/**
 * Веса подобраны так, чтобы сумма была ровно 1: тогда `coverage` читается как
 * «какая доля панели проверена», а не как абстрактное число.
 */
export const FILTER_SIGNAL_META: Readonly<
  Record<FilterSignalId, { titleRu: string; weight: number }>
> = {
  text_bb: { titleRu: "ББ-текст", weight: 0.15 },
  overoptimization: { titleRu: "переоптимизация", weight: 0.1 },
  traffic_drop: { titleRu: "падение трафика", weight: 0.25 },
  traffic_drop_yoy: { titleRu: "падение трафика год к году", weight: 0.15 },
  impressions_drop: { titleRu: "падение показов", weight: 0.15 },
  serp_dropout: { titleRu: "выпадение из выдачи", weight: 0.15 },
  iks_zero: { titleRu: "ИКС = 0", weight: 0.05 },
};

const DAY_MS = 86_400_000;

function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseDayKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function weekdayOf(key: string): number {
  return parseDayKey(key).getUTCDay();
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Суммирует точки по дате: в `traffic_daily` на дату может быть несколько каналов. */
export function aggregateDaily(points: readonly DailyPoint[]): Map<string, number> {
  const byDate = new Map<string, number>();
  for (const point of points) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(point.date)) continue;
    if (!Number.isFinite(point.value)) continue;
    byDate.set(point.date, (byDate.get(point.date) ?? 0) + point.value);
  }
  return byDate;
}

export interface SeriesComparison {
  status: "ok" | "insufficient_data";
  reason: string | null;
  actual: number;
  expected: number | null;
  ratio: number | null;
  /** Ожидаемая база, приведённая к неделе. */
  weeklyBaseline: number | null;
  baselineDays: number;
  periodCoverage: number;
  periodDays: number;
}

const INSUFFICIENT = {
  actual: 0,
  expected: null,
  ratio: null,
  weeklyBaseline: null,
  baselineDays: 0,
} as const;

/**
 * §17.4: база — медиана за 4 недели по дням недели.
 *
 * Сравнивать «сумму периода с суммой предыдущего периода» нельзя: в периоде
 * может быть разное число выходных. Медиана по дню недели убирает и это, и
 * отдельные выбросы.
 */
export function compareSeries(input: {
  points: readonly DailyPoint[];
  periodDays: number;
  now: Date;
  baselineWeeks?: number;
  minPeriodCoverage?: number;
}): SeriesComparison {
  const baselineWeeks = input.baselineWeeks ?? 4;
  const minCoverage = input.minPeriodCoverage ?? 0.9;
  const periodDays = Math.max(1, Math.round(input.periodDays));
  const byDate = aggregateDaily(input.points);

  const end = new Date(
    Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate()),
  );
  const periodStart = addDays(end, -(periodDays - 1));

  let actual = 0;
  let periodPresent = 0;
  for (let index = 0; index < periodDays; index += 1) {
    const value = byDate.get(toDayKey(addDays(periodStart, index)));
    if (value === undefined) continue;
    actual += value;
    periodPresent += 1;
  }
  const periodCoverage = periodPresent / periodDays;
  if (periodCoverage < minCoverage) {
    return {
      ...INSUFFICIENT,
      status: "insufficient_data",
      reason: `в периоде ${periodPresent} из ${periodDays} дней с данными`,
      actual,
      periodCoverage,
      periodDays,
    };
  }

  const baselineEnd = addDays(periodStart, -1);
  const baselineStart = addDays(baselineEnd, -(baselineWeeks * 7 - 1));
  const perWeekday = new Map<number, number[]>();
  let baselineDays = 0;
  for (let cursor = baselineStart; cursor <= baselineEnd; cursor = addDays(cursor, 1)) {
    const key = toDayKey(cursor);
    const value = byDate.get(key);
    if (value === undefined) continue;
    baselineDays += 1;
    const weekday = weekdayOf(key);
    const values = perWeekday.get(weekday) ?? [];
    values.push(value);
    perWeekday.set(weekday, values);
  }

  if (baselineDays < baselineWeeks * 7 * 0.75) {
    return {
      ...INSUFFICIENT,
      status: "insufficient_data",
      reason: `база короче ${baselineWeeks} недель: ${baselineDays} дней`,
      actual,
      baselineDays,
      periodCoverage,
      periodDays,
    };
  }

  let expected = 0;
  for (let index = 0; index < periodDays; index += 1) {
    const weekday = weekdayOf(toDayKey(addDays(periodStart, index)));
    const values = perWeekday.get(weekday);
    if (!values || values.length === 0) {
      return {
        ...INSUFFICIENT,
        status: "insufficient_data",
        reason: "в базе нет данных по всем дням недели",
        actual,
        baselineDays,
        periodCoverage,
        periodDays,
      };
    }
    expected += median(values);
  }

  return {
    status: "ok",
    reason: expected > 0 ? null : "нулевая база за 4 недели",
    actual,
    expected,
    ratio: expected > 0 ? actual / expected : null,
    weeklyBaseline: (expected * 7) / periodDays,
    baselineDays,
    periodCoverage,
    periodDays,
  };
}

/**
 * §17.4: YoY включается только при истории ≥ 12 месяцев.
 * Сравниваются те же календарные даты год назад (365 дней), а не «прошлый
 * период»: иначе сезонность принимается за падение.
 */
export function compareYearOverYear(input: {
  points: readonly DailyPoint[];
  periodDays: number;
  now: Date;
  minPeriodCoverage?: number;
}): SeriesComparison {
  const minCoverage = input.minPeriodCoverage ?? 0.9;
  const periodDays = Math.max(1, Math.round(input.periodDays));
  const byDate = aggregateDaily(input.points);

  const end = new Date(
    Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate()),
  );
  const currentStart = addDays(end, -(periodDays - 1));
  const previousStart = addDays(currentStart, -365);

  const sumPeriod = (start: Date): { sum: number; present: number } => {
    let sum = 0;
    let present = 0;
    for (let index = 0; index < periodDays; index += 1) {
      const value = byDate.get(toDayKey(addDays(start, index)));
      if (value === undefined) continue;
      sum += value;
      present += 1;
    }
    return { sum, present };
  };

  const current = sumPeriod(currentStart);
  const previous = sumPeriod(previousStart);
  const currentCoverage = current.present / periodDays;
  const previousCoverage = previous.present / periodDays;

  if (currentCoverage < minCoverage || previousCoverage < minCoverage) {
    return {
      ...INSUFFICIENT,
      status: "insufficient_data",
      reason: `нет истории за 12 месяцев: ${previous.present} из ${periodDays} дней прошлого периода`,
      actual: current.sum,
      baselineDays: previous.present,
      periodCoverage: currentCoverage,
      periodDays,
    };
  }

  return {
    status: "ok",
    reason: previous.sum > 0 ? null : "нулевая база год назад",
    actual: current.sum,
    expected: previous.sum,
    ratio: previous.sum > 0 ? current.sum / previous.sum : null,
    weeklyBaseline: previous.sum > 0 ? (previous.sum * 7) / periodDays : null,
    baselineDays: previous.present,
    periodCoverage: currentCoverage,
    periodDays,
  };
}

function signalBase(id: FilterSignalId): Pick<FilterSignalResult, "id" | "titleRu" | "weight"> {
  const meta = FILTER_SIGNAL_META[id];
  return { id, titleRu: meta.titleRu, weight: meta.weight };
}

function dropSignal(
  id: FilterSignalId,
  comparison: SeriesComparison,
  dropRatio: number,
  minWeekly: number,
): FilterSignalResult {
  const base = signalBase(id);
  if (comparison.status === "insufficient_data") {
    return {
      ...base,
      status: "insufficient_data",
      strength: null,
      detail: comparison.reason ?? "нет данных",
      value: null,
      baseline: null,
    };
  }
  if (comparison.ratio === null || comparison.weeklyBaseline === null) {
    return {
      ...base,
      status: "insufficient_data",
      strength: null,
      detail: comparison.reason ?? "нулевая база",
      value: comparison.actual,
      baseline: comparison.expected,
    };
  }
  if (comparison.weeklyBaseline < minWeekly) {
    return {
      ...base,
      status: "insufficient_data",
      strength: null,
      detail: `малый объём: ${round2(comparison.weeklyBaseline)}/нед < ${minWeekly}`,
      value: comparison.actual,
      baseline: comparison.expected,
    };
  }
  if (comparison.ratio >= dropRatio) {
    return {
      ...base,
      status: "clear",
      strength: 0,
      detail: `факт/база = ${round2(comparison.ratio)} (порог ${dropRatio})`,
      value: comparison.actual,
      baseline: comparison.expected,
    };
  }
  return {
    ...base,
    status: "triggered",
    strength: clamp01((dropRatio - comparison.ratio) / dropRatio),
    detail: `факт/база = ${round2(comparison.ratio)} (порог ${dropRatio})`,
    value: comparison.actual,
    baseline: comparison.expected,
  };
}

function iksSignal(iks: number | null): FilterSignalResult {
  const base = signalBase("iks_zero");
  if (iks === null || !Number.isFinite(iks)) {
    return {
      ...base,
      status: "unavailable",
      strength: null,
      detail: "ИКС не получен",
      value: null,
      baseline: null,
    };
  }
  if (iks === 0) {
    return {
      ...base,
      status: "triggered",
      strength: 1,
      detail: "ИКС = 0",
      value: 0,
      baseline: null,
    };
  }
  return {
    ...base,
    status: "clear",
    strength: 0,
    detail: `ИКС = ${iks}`,
    value: iks,
    baseline: null,
  };
}

/**
 * ББ-признаки для панели §17.4 — только масштабно-инвариантные метрики §17.11:
 * водность (доля стоп-слов), заспамленность (доля повторов сверх нормы),
 * внутренняя уникальность (шинглы).
 *
 * Классическая и академическая тошнота здесь сознательно НЕ используются:
 * это абсолютные f_max и sqrt(f_max), они растут вместе с объёмом текста.
 * Замер на реальном крауле (MDN, 16 русских страниц) дал «ББ-текст» на 16 из
 * 16 страниц только из-за f_max в тысячах слов — 100% ложных срабатываний.
 * Плотность главной леммы проверяется отдельным признаком «переоптимизация»
 * против ТОП-10, а не абсолютным порогом.
 */
function textBbSignal(
  pages: readonly FilterTextPage[],
  thresholds: FilterThresholds,
): FilterSignalResult {
  const base = signalBase("text_bb");
  if (pages.length === 0) {
    return {
      ...base,
      status: "unavailable",
      strength: null,
      detail: "нет страниц с текстом",
      value: null,
      baseline: null,
    };
  }
  const russian = pages.filter(isRussianPage);
  if (russian.length === 0) {
    return {
      ...base,
      status: "unavailable",
      strength: null,
      detail: `нет страниц на русском (проверено ${pages.length}) — метрики §17.11 русскоязычные`,
      value: 0,
      baseline: pages.length,
    };
  }
  const flagged = russian.filter((page) => {
    const metrics = page.metrics;
    return (
      metrics.wateriness * 100 > thresholds.waterMax ||
      metrics.spamminess * 100 > thresholds.spamMax ||
      metrics.internalUniqueness < thresholds.minInternalUniqueness
    );
  });
  const share = flagged.length / russian.length;
  return {
    ...base,
    status: share >= thresholds.bbPageShare ? "triggered" : "clear",
    strength: share >= thresholds.bbPageShare ? clamp01(share) : 0,
    detail: `страниц с ББ-признаками (водность/заспамленность/уникальность): ${
      flagged.length
    } из ${russian.length} (${Math.round(share * 100)}%)`,
    value: flagged.length,
    baseline: russian.length,
  };
}

function overoptimizationSignal(
  pages: readonly FilterTextPage[],
  thresholds: FilterThresholds,
): FilterSignalResult {
  const base = signalBase("overoptimization");
  const comparable = pages.filter(
    (page) => isRussianPage(page) && page.topLemmaShare !== null && page.topLemmaShare > 0,
  );
  if (comparable.length === 0) {
    return {
      ...base,
      status: "unavailable",
      strength: null,
      detail: "нет ТОП-10 для сравнения плотности",
      value: null,
      baseline: null,
    };
  }
  const over = comparable.filter((page) => {
    const share = page.metrics.topLemmas[0]?.share ?? 0;
    return share > (page.topLemmaShare ?? 0) * thresholds.overoptFactor;
  });
  const share = over.length / comparable.length;
  return {
    ...base,
    status: share >= thresholds.overoptPageShare ? "triggered" : "clear",
    strength: share >= thresholds.overoptPageShare ? clamp01(share) : 0,
    detail: `страниц с плотностью выше ТОП ×${thresholds.overoptFactor}: ${over.length} из ${comparable.length}`,
    value: over.length,
    baseline: comparable.length,
  };
}

function serpDropoutSignal(serp: FilterSerpDropout | null): FilterSignalResult {
  const base = signalBase("serp_dropout");
  if (serp === null || serp.checkedUrls <= 0) {
    return {
      ...base,
      status: "unavailable",
      strength: null,
      detail: "SERP-проверка недоступна: нет провайдера выдачи",
      value: null,
      baseline: null,
    };
  }
  const share = serp.droppedUrls / serp.checkedUrls;
  return {
    ...base,
    status: serp.droppedUrls > 0 ? "triggered" : "clear",
    strength: serp.droppedUrls > 0 ? clamp01(share) : 0,
    detail: `выпало ${serp.droppedUrls} из ${serp.checkedUrls} (${serp.method})`,
    value: serp.droppedUrls,
    baseline: serp.checkedUrls,
  };
}

export interface FilterAssessmentInput {
  /** Страницы для текстовых признаков. */
  pages?: readonly FilterTextPage[];
  /** Дневные визиты из Метрики (источник `metrika`). */
  traffic?: readonly DailyPoint[];
  /** Дневные показы из Вебмастера. */
  impressions?: readonly DailyPoint[];
  iks?: number | null;
  /** Результат SERP-проверки выпадения; `null` — провайдера нет. */
  serp?: FilterSerpDropout | null;
  periodDays: number;
  now: Date;
  thresholds?: Partial<FilterThresholds>;
}

export interface FilterAssessment {
  version: string;
  checkedAt: string;
  periodDays: number;
  signals: FilterSignalResult[];
  triggered: FilterSignalId[];
  /** 0..1: нормированная взвешенная сумма среди проверенных признаков. */
  confidence: number;
  /** 0..100 для БД и вердикта. */
  confidencePct: number;
  /** Доля веса панели, которую удалось проверить. */
  coverage: number;
  verdict: string;
  baseline: Record<string, unknown>;
  notes: string[];
}

function comparisonBaseline(comparison: SeriesComparison): Record<string, unknown> {
  return {
    status: comparison.status,
    reason: comparison.reason,
    actual: comparison.actual,
    expected: comparison.expected,
    ratio: comparison.ratio === null ? null : round4(comparison.ratio),
    weeklyBaseline:
      comparison.weeklyBaseline === null ? null : round2(comparison.weeklyBaseline),
    baselineDays: comparison.baselineDays,
    periodCoverage: round4(comparison.periodCoverage),
  };
}

export function evaluateFilters(input: FilterAssessmentInput): FilterAssessment {
  const thresholds: FilterThresholds = {
    ...FILTER_DEFAULT_THRESHOLDS,
    ...input.thresholds,
  };
  const periodDays = Math.max(7, Math.round(input.periodDays));
  const pages = input.pages ?? [];
  const trafficPoints = input.traffic ?? [];
  const impressionPoints = input.impressions ?? [];

  const traffic = compareSeries({ points: trafficPoints, periodDays, now: input.now });
  const trafficYoy = compareYearOverYear({ points: trafficPoints, periodDays, now: input.now });
  const impressions = compareSeries({
    points: impressionPoints,
    periodDays,
    now: input.now,
  });

  const overoptimization = overoptimizationSignal(pages, thresholds);
  const signals: FilterSignalResult[] = [
    dropSignal("traffic_drop", traffic, thresholds.trafficDropRatio, thresholds.minWeeklyVisits),
    dropSignal(
      "traffic_drop_yoy",
      trafficYoy,
      thresholds.yoyDropRatio,
      thresholds.minWeeklyVisits,
    ),
    dropSignal(
      "impressions_drop",
      impressions,
      thresholds.impressionsDropRatio,
      thresholds.minWeeklyImpressions,
    ),
    iksSignal(input.iks ?? null),
    textBbSignal(pages, thresholds),
    overoptimization,
    serpDropoutSignal(input.serp ?? null),
  ];

  const available = signals.filter((signal) => signal.strength !== null);
  const availableWeight = available.reduce((sum, signal) => sum + signal.weight, 0);
  const weighted = available.reduce(
    (sum, signal) => sum + signal.weight * (signal.strength ?? 0),
    0,
  );
  const confidence = availableWeight > 0 ? round4(weighted / availableWeight) : 0;
  const confidencePct = Math.round(confidence * 100);
  const coverage = round4(availableWeight);
  const triggered = signals.filter((signal) => signal.status === "triggered");
  const names = triggered.map((signal) => signal.titleRu).join(", ");

  let verdict: string;
  if (available.length === 0 || coverage < thresholds.minCoverage) {
    verdict = `недостаточно данных для оценки (проверено ${Math.round(coverage * 100)}% панели)`;
  } else if (triggered.length === 0) {
    verdict = `признаков не обнаружено (уверенность ${confidencePct}%)`;
  } else if (confidence >= thresholds.verdictThreshold) {
    verdict = `признаки: ${names} (уверенность ${confidencePct}%)`;
  } else {
    verdict = `слабые признаки: ${names} (уверенность ${confidencePct}%)`;
  }

  const notes: string[] = [
    "панель признаков, а не диагноз: вердикт не утверждает, что фильтр применён",
    "база трафика и показов — медиана 4 недель по дням недели; YoY — те же даты год назад при истории ≥ 12 мес",
  ];
  if (traffic.status !== "ok") {
    notes.push(`трафик: ${traffic.reason ?? "нет данных"} — падение трафика не оценено`);
  }
  if (trafficYoy.status !== "ok") {
    notes.push(`YoY: ${trafficYoy.reason ?? "нет данных"} — сравнение год к году не оценено`);
  }
  if (impressions.status !== "ok") {
    notes.push(`показы: ${impressions.reason ?? "нет данных"} — падение показов не оценено`);
  }
  if (input.iks === null || input.iks === undefined) {
    notes.push("ИКС не получен — признак «ИКС = 0» не оценён");
  }
  if (pages.length === 0) {
    notes.push("нет страниц с читаемым HTML — ББ-текст и переоптимизация не оценены");
  } else if (!pages.some(isRussianPage)) {
    notes.push(
      "страницы не на русском — метрики §17.11 (стоп-слова, лемматизация) к ним неприменимы, ББ-текст не оценён",
    );
  }
  if (overoptimization.status === "unavailable") {
    notes.push("переоптимизация не оценена: нет ТОП-10 для сравнения плотности");
  }
  if ((input.serp ?? null) === null) {
    notes.push("выпадение по title/уникальной подстроке не проверялось: нет SERP-провайдера");
  }
  if (coverage < thresholds.minCoverage) {
    notes.push(
      `проверено ${Math.round(coverage * 100)}% панели — для вердикта нужно ≥ ${Math.round(
        thresholds.minCoverage * 100,
      )}%`,
    );
  }

  return {
    version: FILTERS_VERSION,
    checkedAt: input.now.toISOString(),
    periodDays,
    signals,
    triggered: triggered.map((signal) => signal.id),
    confidence,
    confidencePct,
    coverage,
    verdict,
    baseline: {
      periodDays,
      traffic: comparisonBaseline(traffic),
      trafficYoy: comparisonBaseline(trafficYoy),
      impressions: comparisonBaseline(impressions),
      textPages: pages.length,
      iks: input.iks ?? null,
      serp: input.serp ?? null,
    },
    notes,
  };
}
