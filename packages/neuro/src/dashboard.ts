/**
 * GEO command center: чистая агрегация нейро-метрик для дашборда проекта.
 *
 * Принципы те же, что в aggregate.ts: null — «н/д», не ноль; метрики
 * взвешиваются по числу ok-проверок; частота (wordstat) только весит
 * видимость, не подменяет её.
 */

export interface EngineMetricInput {
  engine: string;
  mentionRate: number | null;
  citationRate: number | null;
  sov: number | null;
  geoRank: number | null;
  sentimentScore: number | null;
  promptsChecked: number;
  /** Набор промптов — для счётчика sets в агрегате. */
  setId?: string;
}

export interface EngineMetricAgg {
  engine: string;
  mentionRate: number | null;
  citationRate: number | null;
  sov: number | null;
  geoRank: number | null;
  sentimentScore: number | null;
  promptsChecked: number;
  /** Сколько наборов вошло в агрегат. */
  sets?: number;
}

export interface EngineMetricDelta extends EngineMetricAgg {
  mentionRateDelta: number | null;
  citationRateDelta: number | null;
  sovDelta: number | null;
  geoRankDelta: number | null;
  sentimentDelta: number | null;
}

function weightedAvg(
  rows: readonly EngineMetricInput[],
  pick: (row: EngineMetricInput) => number | null,
): number | null {
  let sum = 0;
  let weight = 0;
  for (const row of rows) {
    const value = pick(row);
    const w = Math.max(0, row.promptsChecked);
    if (value === null || w === 0) continue;
    sum += value * w;
    weight += w;
  }
  return weight === 0 ? null : sum / weight;
}

/** Сводит строки neuro_metrics_daily (срез за дату, все наборы) по движкам. */
export function aggregateEngineMetrics(rows: readonly EngineMetricInput[]): EngineMetricAgg[] {
  const byEngine = new Map<string, EngineMetricInput[]>();
  for (const row of rows) {
    const list = byEngine.get(row.engine) ?? [];
    list.push(row);
    byEngine.set(row.engine, list);
  }
  return [...byEngine.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([engine, group]) => ({
      engine,
      mentionRate: weightedAvg(group, (row) => row.mentionRate),
      citationRate: weightedAvg(group, (row) => row.citationRate),
      sov: weightedAvg(group, (row) => row.sov),
      geoRank: weightedAvg(group, (row) => row.geoRank),
      sentimentScore: weightedAvg(group, (row) => row.sentimentScore),
      promptsChecked: group.reduce((acc, row) => acc + row.promptsChecked, 0),
      sets: new Set(group.map((row) => row.setId ?? "")).size,
    }));
}

function diffValue(after: number | null, before: number | null): number | null {
  if (after === null || before === null) return null;
  return after - before;
}

/** Текущий срез против предыдущего; движки без пары получают null-дельты. */
export function diffEngineMetrics(
  current: readonly EngineMetricAgg[],
  previous: readonly EngineMetricAgg[],
): EngineMetricDelta[] {
  const before = new Map(previous.map((row) => [row.engine, row]));
  return current.map((row) => {
    const prev = before.get(row.engine);
    return {
      ...row,
      mentionRateDelta: diffValue(row.mentionRate, prev?.mentionRate ?? null),
      citationRateDelta: diffValue(row.citationRate, prev?.citationRate ?? null),
      sovDelta: diffValue(row.sov, prev?.sov ?? null),
      geoRankDelta: diffValue(row.geoRank, prev?.geoRank ?? null),
      sentimentDelta: diffValue(row.sentimentScore, prev?.sentimentScore ?? null),
    };
  });
}

// --- Промпты ---

/** Облегчённая проверка: только то, что нужно дашборду. */
export interface PromptCheckLite {
  promptId: string;
  engine: string;
  status: string;
  brandMentioned: boolean;
  siteCited: boolean;
  /** Смещение первого упоминания бренда в тексте ответа (1-based). */
  brandFirstPos: number | null;
  /** Конкурент → смещение его первого упоминания. */
  competitorFirstPos: Record<string, number>;
  sentimentScore: number | null;
}

export interface PromptPerformance {
  promptId: string;
  /** Успешные проверки (последний ok на движок). */
  ok: number;
  engines: number;
  mentionRate: number | null;
  citationRate: number | null;
  /** Средний ранг бренда по движкам, где он упомянут; null — ни разу. */
  brandRank: number | null;
  sentimentScore: number | null;
}

/** Место бренда среди упомянутых сущностей по смещению первого вхождения. */
export function brandRankOf(
  brandFirstPos: number | null,
  competitorFirstPos: Readonly<Record<string, number>>,
): number | null {
  if (brandFirstPos === null) return null;
  let earlier = 0;
  for (const pos of Object.values(competitorFirstPos)) {
    if (Number.isFinite(pos) && pos < brandFirstPos) earlier += 1;
  }
  return earlier + 1;
}

/**
 * Производительность промптов по последним ok-проверкам (по одной на
 * движок — caller отбирает DISTINCT ON). Строки без ok-проверок отсутствуют.
 */
export function buildPromptPerformance(checks: readonly PromptCheckLite[]): PromptPerformance[] {
  const byPrompt = new Map<string, PromptCheckLite[]>();
  for (const check of checks) {
    if (check.status !== "ok") continue;
    const list = byPrompt.get(check.promptId) ?? [];
    list.push(check);
    byPrompt.set(check.promptId, list);
  }

  const rows: PromptPerformance[] = [];
  for (const [promptId, group] of byPrompt) {
    const ok = group.length;
    const mentioned = group.filter((check) => check.brandMentioned).length;
    const cited = group.filter((check) => check.siteCited).length;
    const ranks = group
      .map((check) => brandRankOf(check.brandFirstPos, check.competitorFirstPos))
      .filter((rank): rank is number => rank !== null);
    const sentimentValues = group
      .map((check) => check.sentimentScore)
      .filter((score): score is number => score !== null && Number.isFinite(score));
    rows.push({
      promptId,
      ok,
      engines: new Set(group.map((check) => check.engine)).size,
      mentionRate: ok === 0 ? null : mentioned / ok,
      citationRate: ok === 0 ? null : cited / ok,
      brandRank: ranks.length === 0 ? null : ranks.reduce((a, b) => a + b, 0) / ranks.length,
      sentimentScore:
        sentimentValues.length === 0
          ? null
          : sentimentValues.reduce((a, b) => a + b, 0) / sentimentValues.length,
    });
  }
  return rows.sort((a, b) => a.promptId.localeCompare(b.promptId));
}

// --- Частота (wordstat) ---

/** Нормализация для сопоставления фразы промпта и wordstat_results.phrase. */
export function normalizePhraseKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export interface WordstatFreqRow {
  phraseKey: string;
  region: string;
  freqType: string;
  shows: number;
  /** epoch ms — для выбора самой свежей строки. */
  collectedAt: number;
}

const FREQ_TYPE_PRIORITY: Record<string, number> = {
  phrase: 0,
  base: 1,
  exact: 2,
  source_unspecified: 3,
};

/**
 * Выбор частоты для промпта: сначала регион из предпочтений (в порядке
 * списка), затем приоритет типа частоты, затем свежесть. null — нет данных.
 */
export function pickWordstatShows(
  rows: readonly WordstatFreqRow[],
  preferredRegions: readonly string[],
): number | null {
  if (rows.length === 0) return null;
  const regionRank = new Map(preferredRegions.map((region, index) => [region, index]));
  const sorted = [...rows].sort((a, b) => {
    const regionDiff =
      (regionRank.get(a.region) ?? Number.MAX_SAFE_INTEGER) -
      (regionRank.get(b.region) ?? Number.MAX_SAFE_INTEGER);
    if (regionDiff !== 0) return regionDiff;
    const typeDiff =
      (FREQ_TYPE_PRIORITY[a.freqType] ?? 99) - (FREQ_TYPE_PRIORITY[b.freqType] ?? 99);
    if (typeDiff !== 0) return typeDiff;
    return b.collectedAt - a.collectedAt;
  });
  return sorted[0]!.shows;
}

// --- Взвешенная видимость ---

export interface WeightedVisibility {
  /** Σ(freq·mentionRate)/Σ(freq); null — нет промптов с частотой. */
  value: number | null;
  /** Промптов с известной частотой. */
  covered: number;
  total: number;
  freqTotal: number;
}

/**
 * Видимость, взвешенная спросом: промпт с частотой 1000 весит больше,
 * чем с 10. Промпты без частоты в среднее не входят — value null,
 * если частот нет ни у одного.
 */
export function weightedVisibility(
  rows: readonly { mentionRate: number | null; freq: number | null }[],
): WeightedVisibility {
  let weighted = 0;
  let freqTotal = 0;
  let covered = 0;
  for (const row of rows) {
    if (row.freq === null || row.freq <= 0 || row.mentionRate === null) continue;
    weighted += row.mentionRate * row.freq;
    freqTotal += row.freq;
    covered += 1;
  }
  return {
    value: freqTotal === 0 ? null : weighted / freqTotal,
    covered,
    total: rows.length,
    freqTotal,
  };
}
