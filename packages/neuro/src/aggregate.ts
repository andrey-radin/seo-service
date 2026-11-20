import type { NeuroCheckStatus } from "./types";

/**
 * F-T2-19 §13.5–13.9: агрегация накопленной базы `ai_checks`.
 *
 * Метрики считаются только по проверкам со статусом `ok`: `login_required`,
 * `captcha`, `unavailable`, `no_answer` — это не «ноль упоминаний», а отсутствие
 * данных. Пустая база даёт `null` («н/д»), а не 0 (§13.5, §28.8).
 *
 * GEO Rank проектно-локален: знаменатель — максимум цитирований домена в базе
 * ЭТОГО проекта за 180 дней (§13.9). Между проектами значения несравнимы.
 */

export const GEO_RANK_WINDOW_DAYS = 180;

export interface AggregateCheck {
  engine: string;
  status: NeuroCheckStatus | string;
  brandMentioned: boolean;
  siteCited: boolean;
  siteSourcePosition: number | null;
  /** Упоминания конкурентов: имя или домен → число вхождений. */
  competitorMentions: Record<string, number>;
  /** Домены источников ответа (уже нормализованные, без доменов движка). */
  sourceDomains: readonly string[];
}

export interface DomainCitationCount {
  domain: string;
  citations: number;
  /** Сколько проверок цитировали домен (для breakdown). */
  checks: number;
}

export interface GeoRankResult {
  /** 0–100 или `null`, если база пуста. */
  value: number | null;
  denominatorDomain: string | null;
  denominatorValue: number;
  domainsCount: number;
  checksCount: number;
  /** Цитирований нашего домена в окне. */
  ourCitations: number;
}

export interface NeuroDailyMetricRecord {
  engine: string;
  promptsChecked: number;
  mentionRate: number | null;
  citationRate: number | null;
  avgSourcePosition: number | null;
  sov: number | null;
  sovTracked: number | null;
  geoRank: number | null;
  baseSize: number;
  trackedSetHash: string;
  breakdown: Record<string, unknown>;
}

export interface DailyAggregateInput {
  /** Дата агрегата `YYYY-MM-DD` (MSK). */
  date: string;
  ourDomain: string;
  /** Отслеживаемые конкуренты: бренды и/или домены. */
  tracked: readonly string[];
  /** Проверки за дату (все статусы — фильтр по `ok` внутри). */
  checks: readonly AggregateCheck[];
  /** База цитирований за окно 180 дней — знаменатель GEO Rank. */
  geoBase: readonly DomainCitationCount[];
  /** Размер всей базы `ai_checks` проекта (растёт, §13.6). */
  baseSize: number;
}

export interface DailyAggregateResult {
  date: string;
  trackedSetHash: string;
  metrics: NeuroDailyMetricRecord[];
  notes: string[];
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function ratio(part: number, total: number): number | null {
  return total === 0 ? null : round4(part / total);
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return round2(sum / values.length);
}

/** Нормализация домена/бренда для сравнения: нижний регистр, без www и точки. */
export function normalizeDomainKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "");
}

/**
 * Стабильный маркер набора отслеживаемых (§13.9): FNV-1a по двум сдвигам,
 * без Node-only зависимостей — пакет остаётся чистым доменом.
 */
export function trackedSetHash(domains: readonly string[]): string {
  const keys = [...new Set(domains.map(normalizeDomainKey).filter((key) => key.length > 0))].sort();
  const payload = keys.join("\n");
  return `${fnv1a(payload, 0x811c9dc5)}${fnv1a(payload, 0x01000193)}`;
}

function fnv1a(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** §13.9: GEO Rank = цитирования нашего домена / максимум базы × 100. */
export function computeGeoRank(input: {
  ourDomain: string;
  base: readonly DomainCitationCount[];
}): GeoRankResult {
  const ourKey = normalizeDomainKey(input.ourDomain);
  let denominatorDomain: string | null = null;
  let denominatorValue = 0;
  let ourCitations = 0;
  let checksCount = 0;
  const domains = new Set<string>();

  for (const entry of input.base) {
    const key = normalizeDomainKey(entry.domain);
    if (key.length === 0) continue;
    domains.add(key);
    checksCount = Math.max(checksCount, entry.checks);
    if (key === ourKey) ourCitations += entry.citations;
    if (entry.citations > denominatorValue) {
      denominatorValue = entry.citations;
      denominatorDomain = key;
    }
  }

  if (denominatorValue === 0) {
    return {
      value: null,
      denominatorDomain: null,
      denominatorValue: 0,
      domainsCount: domains.size,
      checksCount,
      ourCitations,
    };
  }

  return {
    value: round2(Math.min(100, (ourCitations / denominatorValue) * 100)),
    denominatorDomain,
    denominatorValue,
    domainsCount: domains.size,
    checksCount,
    ourCitations,
  };
}

function competitorMentionsTotal(check: AggregateCheck): number {
  return Object.values(check.competitorMentions).reduce(
    (acc, count) => acc + (Number.isFinite(count) && count > 0 ? count : 0),
    0,
  );
}

function trackedMentionsTotal(
  check: AggregateCheck,
  trackedKeys: ReadonlySet<string>,
): number {
  let total = 0;
  for (const [name, count] of Object.entries(check.competitorMentions)) {
    if (!Number.isFinite(count) || count <= 0) continue;
    if (trackedKeys.has(normalizeDomainKey(name))) total += count;
  }
  return total;
}

interface EngineSlice {
  checked: number;
  ok: number;
  mentioned: number;
  cited: number;
  positions: number[];
  ourMentions: number;
  competitorMentions: number;
  trackedMentions: number;
  failedByStatus: Record<string, number>;
}

function emptySlice(): EngineSlice {
  return {
    checked: 0,
    ok: 0,
    mentioned: 0,
    cited: 0,
    positions: [],
    ourMentions: 0,
    competitorMentions: 0,
    trackedMentions: 0,
    failedByStatus: {},
  };
}

/**
 * Считает дневные метрики по движкам. Возвращает по строке на движок: строки
 * с нулём успешных проверок тоже нужны — это честное «н/д», а не отсутствие
 * движка в отчёте.
 */
export function aggregateDaily(input: DailyAggregateInput): DailyAggregateResult {
  const trackedKeys = new Set<string>(
    [input.ourDomain, ...input.tracked].map(normalizeDomainKey).filter((key) => key.length > 0),
  );
  const hash = trackedSetHash([input.ourDomain, ...input.tracked]);
  const geo = computeGeoRank({ ourDomain: input.ourDomain, base: input.geoBase });

  const slices = new Map<string, EngineSlice>();
  for (const check of input.checks) {
    const engine = check.engine;
    const slice = slices.get(engine) ?? emptySlice();
    slices.set(engine, slice);

    slice.checked += 1;
    if (check.status !== "ok") {
      slice.failedByStatus[check.status] = (slice.failedByStatus[check.status] ?? 0) + 1;
      continue;
    }

    slice.ok += 1;
    if (check.brandMentioned) slice.mentioned += 1;
    if (check.siteCited) {
      slice.cited += 1;
      if (typeof check.siteSourcePosition === "number" && check.siteSourcePosition > 0) {
        slice.positions.push(check.siteSourcePosition);
      }
    }
    slice.ourMentions += check.brandMentioned ? 1 : 0;
    slice.competitorMentions += competitorMentionsTotal(check);
    slice.trackedMentions += trackedMentionsTotal(check, trackedKeys);
  }

  const metrics: NeuroDailyMetricRecord[] = [...slices.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([engine, slice]) => {
      const sovDenominator = slice.ourMentions + slice.competitorMentions;
      const sovTrackedDenominator = slice.ourMentions + slice.trackedMentions;
      return {
        engine,
        promptsChecked: slice.ok,
        mentionRate: ratio(slice.mentioned, slice.ok),
        citationRate: ratio(slice.cited, slice.ok),
        avgSourcePosition: average(slice.positions),
        sov: ratio(slice.ourMentions, sovDenominator),
        sovTracked: ratio(slice.ourMentions, sovTrackedDenominator),
        geoRank: geo.value,
        baseSize: input.baseSize,
        trackedSetHash: hash,
        breakdown: {
          date: input.date,
          checked: slice.checked,
          ok: slice.ok,
          failedByStatus: slice.failedByStatus,
          ourMentions: slice.ourMentions,
          competitorMentions: slice.competitorMentions,
          trackedMentions: slice.trackedMentions,
          denominator: {
            domain: geo.denominatorDomain,
            value: geo.denominatorValue,
            domainsCount: geo.domainsCount,
            checksCount: geo.checksCount,
            ourCitations: geo.ourCitations,
            windowDays: GEO_RANK_WINDOW_DAYS,
          },
          trackedSet: [...trackedKeys].sort(),
          trackedSetHash: hash,
        },
      };
    });

  const notes: string[] = [
    `метрики по нашей базе проверок, ${input.baseSize} строк (§13.5)`,
    "GEO Rank проектно-локален: знаменатель — максимум цитирований в базе этого проекта за 180 дней, между проектами несравним (§13.9)",
  ];
  const noOk = metrics.filter((metric) => metric.promptsChecked === 0);
  if (noOk.length > 0) {
    notes.push(
      `нет успешных проверок: ${noOk.map((metric) => metric.engine).join(", ")} — метрики «н/д», а не нули`,
    );
  }
  if (metrics.length === 0) {
    notes.push("за дату нет проверок — агрегат не создавался");
  }

  return { date: input.date, trackedSetHash: hash, metrics, notes };
}

export interface MetricDelta {
  engine: string;
  mentionRate: number | null;
  citationRate: number | null;
  geoRank: number | null;
  /** Разница с прошлым агрегатом; `null` — сравнивать не с чем. */
  mentionRateDelta: number | null;
  citationRateDelta: number | null;
  geoRankDelta: number | null;
}

/**
 * Динамика к прошлому агрегату (§13.5 «динамика по датам»). Если `trackedSetHash`
 * изменился, значения несравнимы — это фиксируется в `notes`, а не сглаживается.
 */
export function computeDynamics(
  current: readonly NeuroDailyMetricRecord[],
  previous: readonly NeuroDailyMetricRecord[],
): { deltas: MetricDelta[]; notes: string[] } {
  const byEngine = new Map(previous.map((metric) => [metric.engine, metric]));
  const notes: string[] = [];
  const deltas: MetricDelta[] = current.map((metric) => {
    const before = byEngine.get(metric.engine);
    if (before === undefined) {
      return {
        engine: metric.engine,
        mentionRate: metric.mentionRate,
        citationRate: metric.citationRate,
        geoRank: metric.geoRank,
        mentionRateDelta: null,
        citationRateDelta: null,
        geoRankDelta: null,
      };
    }
    if (before.trackedSetHash !== metric.trackedSetHash) {
      notes.push(
        `набор отслеживаемых изменился (${before.trackedSetHash} → ${metric.trackedSetHash}) — динамика по ${metric.engine} несравнима`,
      );
      return {
        engine: metric.engine,
        mentionRate: metric.mentionRate,
        citationRate: metric.citationRate,
        geoRank: metric.geoRank,
        mentionRateDelta: null,
        citationRateDelta: null,
        geoRankDelta: null,
      };
    }
    return {
      engine: metric.engine,
      mentionRate: metric.mentionRate,
      citationRate: metric.citationRate,
      geoRank: metric.geoRank,
      mentionRateDelta: diff(metric.mentionRate, before.mentionRate),
      citationRateDelta: diff(metric.citationRate, before.citationRate),
      geoRankDelta: diff(metric.geoRank, before.geoRank),
    };
  });

  if (previous.length === 0) {
    notes.push("прошлых агрегатов нет — динамика не считается");
  }
  return { deltas, notes };
}

function diff(after: number | null, before: number | null): number | null {
  if (after === null || before === null) return null;
  return round4(after - before);
}
