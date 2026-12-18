import {
  aggregateNeuroPromptWindows,
  getWordstatPhraseRows,
  listLatestNeuroPromptChecks,
  listNeuroMetricsDaily,
  listNeuroPromptSets,
  listNeuroPrompts,
  type Database,
  type NeuroMetricDailyRow,
} from "@seo/db";
import {
  aggregateEngineMetrics,
  buildPromptPerformance,
  diffEngineMetrics,
  normalizePhraseKey,
  pickWordstatShows,
  weightedVisibility,
  type EngineMetricAgg,
  type EngineMetricDelta,
  type EngineMetricInput,
  type PromptCheckLite,
  type WeightedVisibility,
  type WordstatFreqRow,
} from "@seo/neuro";

/**
 * View-модель GEO-дашборда (docs/specs/neuro-dashboard.md).
 * Чистая сборка — buildNeuroDashboardModel; loadNeuroDashboard — IO.
 */

export interface NeuroPromptSetInfo {
  id: string;
  name: string;
  brand: string;
  domain: string;
  region: string | null;
}

export interface NeuroPromptRow {
  promptId: string;
  text: string;
  setName: string;
  freq: number | null;
  ok: number;
  engines: number;
  mentionRate: number | null;
  citationRate: number | null;
  brandRank: number | null;
  sentimentScore: number | null;
  /** Доля ok с упоминанием в текущем 30-дневном окне. */
  mentionRatePrev: number | null;
  /** mentionRate окна минус mentionRate предыдущего окна; null — нет пары. */
  mentionRateDelta: number | null;
}

export interface NeuroDashboardModel {
  engines: EngineMetricDelta[];
  weighted: WeightedVisibility;
  /** Взвешенная видимость предыдущего окна той же длины — для дельты KPI. */
  weightedPrev: WeightedVisibility;
  periodDays: number;
  prompts: NeuroPromptRow[];
  /** Есть ли вообще ok-проверки — для empty state. */
  hasChecks: boolean;
  /** Сколько промптов получили частоту из wordstat. */
  freqCoverage: { covered: number; total: number };
}

/** regionLike → первое непустое значение или null. */
export function preferredFreqRegions(
  setRegion: string | null | undefined,
  projectRegion: string | null | undefined,
): string[] {
  const regions = [setRegion, projectRegion]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return [...new Set(regions)];
}

function firstPosition(value: unknown): number | null {
  if (!Array.isArray(value)) return null;
  const pos = value.find((item): item is number => typeof item === "number" && Number.isFinite(item));
  return pos ?? null;
}

function mentionCount(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  const count = (value as Record<string, unknown>).count;
  return typeof count === "number" && Number.isFinite(count) ? count : 0;
}

/** brandMentions/competitorMentions jsonb → позиции первого вхождения. */
export function toPromptCheckLite(row: {
  promptId: string;
  engine: string;
  status: string;
  promptText?: string;
  setId?: string;
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  siteCited: boolean;
  sentimentScore: number | null;
}): PromptCheckLite {
  const competitorFirstPos: Record<string, number> = {};
  for (const [name, mention] of Object.entries(row.competitorMentions ?? {})) {
    const pos = firstPosition(
      typeof mention === "object" && mention !== null
        ? (mention as Record<string, unknown>).positions
        : undefined,
    );
    if (pos !== null) competitorFirstPos[name] = pos;
  }
  return {
    promptId: row.promptId,
    engine: row.engine,
    status: row.status,
    brandMentioned: mentionCount(row.brandMentions) > 0,
    siteCited: row.siteCited,
    brandFirstPos: firstPosition(row.brandMentions?.positions),
    competitorFirstPos,
    sentimentScore: row.sentimentScore,
  };
}

interface WindowAgg {
  ok: number;
  mentioned: number;
}

function windowRate(agg: WindowAgg | undefined): number | null {
  if (!agg || agg.ok === 0) return null;
  return agg.mentioned / agg.ok;
}

export interface NeuroDashboardInput {
  /** Длина окна в днях (одинакова для текущего и предыдущего). */
  periodDays?: number;
  sets: readonly NeuroPromptSetInfo[];
  latestChecks: readonly PromptCheckLite[];
  /** Окно 0–30 дней: promptId → агрегат ok/mentioned. */
  currentWindow: ReadonlyMap<string, WindowAgg>;
  /** Окно 30–60 дней. */
  prevWindow: ReadonlyMap<string, WindowAgg>;
  engineCurrent: readonly EngineMetricAgg[];
  enginePrevious: readonly EngineMetricAgg[];
  /** normalizePhraseKey(текст промпта) → shows. */
  wordstatByPhrase: ReadonlyMap<string, number>;
  /** promptId → текст и имя набора (все промпты, включая без проверок). */
  promptMeta: ReadonlyMap<string, { text: string; setName: string }>;
}

const PROMPT_TABLE_LIMIT = 50;

export function buildNeuroDashboardModel(input: NeuroDashboardInput): NeuroDashboardModel {
  const engines = diffEngineMetrics(input.engineCurrent, input.enginePrevious);

  const checksByPrompt = new Map<string, PromptCheckLite[]>();
  for (const check of input.latestChecks) {
    const list = checksByPrompt.get(check.promptId) ?? [];
    list.push(check);
    checksByPrompt.set(check.promptId, list);
  }
  const perfByPrompt = new Map(
    buildPromptPerformance(input.latestChecks).map((row) => [row.promptId, row]),
  );

  const promptIds = new Set<string>([
    ...input.promptMeta.keys(),
    ...checksByPrompt.keys(),
  ]);

  const prompts: NeuroPromptRow[] = [];
  for (const promptId of promptIds) {
    const meta = input.promptMeta.get(promptId);
    const perf = perfByPrompt.get(promptId);
    const text = meta?.text ?? "";
    const freq = input.wordstatByPhrase.get(normalizePhraseKey(text)) ?? null;
    const currentRate = windowRate(input.currentWindow.get(promptId));
    const prevRate = windowRate(input.prevWindow.get(promptId));
    prompts.push({
      promptId,
      text,
      setName: meta?.setName ?? "",
      freq,
      ok: perf?.ok ?? 0,
      engines: perf?.engines ?? 0,
      mentionRate: perf?.mentionRate ?? null,
      citationRate: perf?.citationRate ?? null,
      brandRank: perf?.brandRank ?? null,
      sentimentScore: perf?.sentimentScore ?? null,
      mentionRatePrev: prevRate,
      mentionRateDelta:
        currentRate !== null && prevRate !== null ? currentRate - prevRate : null,
    });
  }

  prompts.sort((a, b) => {
    if (a.freq === null && b.freq === null) return a.text.localeCompare(b.text, "ru");
    if (a.freq === null) return 1;
    if (b.freq === null) return -1;
    if (b.freq !== a.freq) return b.freq - a.freq;
    return a.text.localeCompare(b.text, "ru");
  });

  const weighted = weightedVisibility(
    prompts.map((row) => ({ mentionRate: row.mentionRate, freq: row.freq })),
  );
  const weightedPrev = weightedVisibility(
    prompts.map((row) => ({ mentionRate: row.mentionRatePrev, freq: row.freq })),
  );

  return {
    engines,
    weighted,
    weightedPrev,
    periodDays: input.periodDays ?? 30,
    prompts: prompts.slice(0, PROMPT_TABLE_LIMIT),
    hasChecks: input.latestChecks.length > 0,
    freqCoverage: { covered: weighted.covered, total: weighted.total },
  };
}

function csvField(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV выгрузка дашборда: секции движков и промптов с честными «н/д». */
export function buildNeuroExportCsv(model: NeuroDashboardModel): string {
  const lines: string[] = [];
  lines.push("# Движки");
  lines.push("engine,mention_rate,citation_rate,sov,geo_rank,sentiment,delta_mention");
  for (const row of model.engines) {
    lines.push([
      row.engine,
      row.mentionRate,
      row.citationRate,
      row.sov,
      row.geoRank,
      row.sentimentScore,
      row.mentionRateDelta,
    ].map(csvField).join(","));
  }
  lines.push("");
  lines.push(`# Промпты (период ${model.periodDays} дн.)`);
  lines.push("prompt,set,frequency,mention_rate,citation_rate,brand_rank,sentiment,mention_delta");
  for (const row of model.prompts) {
    lines.push([
      row.text,
      row.setName,
      row.freq,
      row.mentionRate,
      row.citationRate,
      row.brandRank,
      row.sentimentScore,
      row.mentionRateDelta,
    ].map(csvField).join(","));
  }
  return lines.join("\n") + "\n";
}

// --- IO ---

const DAY_MS = 86_400_000;

/** Допустимые окна дашборда (дни). */
export const NEURO_PERIOD_OPTIONS = [7, 30, 90, 180] as const;
export const NEURO_DEFAULT_PERIOD_DAYS = 30;

export function clampPeriodDays(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return NEURO_DEFAULT_PERIOD_DAYS;
  return Math.min(180, Math.max(7, Math.trunc(numeric)));
}

function neuroSentiment(row: NeuroMetricDailyRow): number | null {
  const sentiment = (row.breakdown ?? {}).sentiment as { avgScore?: number | null } | undefined;
  return typeof sentiment?.avgScore === "number" ? sentiment.avgScore : null;
}

function toEngineInput(row: NeuroMetricDailyRow): EngineMetricInput {
  return {
    engine: row.engine,
    mentionRate: row.mentionRate,
    citationRate: row.citationRate,
    sov: row.sov,
    geoRank: row.geoRank,
    sentimentScore: neuroSentiment(row),
    promptsChecked: row.promptsChecked ?? 0,
    setId: row.setId,
  };
}

/** Последняя и предпоследняя даты neuro_metrics_daily → агрегаты по движкам. */
function engineSlices(rows: readonly NeuroMetricDailyRow[]): {
  current: EngineMetricAgg[];
  previous: EngineMetricAgg[];
} {
  const dates = [...new Set(rows.map((row) => row.date))].sort();
  const latest = dates[dates.length - 1];
  const previous = dates.length > 1 ? dates[dates.length - 2] : undefined;
  const current = rows.filter((row) => row.date === latest).map(toEngineInput);
  const prev = previous ? rows.filter((row) => row.date === previous).map(toEngineInput) : [];
  return {
    current: aggregateEngineMetrics(current),
    previous: aggregateEngineMetrics(prev),
  };
}

export interface NeuroDashboardFilters {
  periodDays?: number;
  engine?: string | null;
  setId?: string | null;
}

export async function loadNeuroDashboard(
  db: Database,
  input: { projectId: string; projectRegion?: string | null } & NeuroDashboardFilters,
): Promise<NeuroDashboardModel> {
  const periodDays = clampPeriodDays(input.periodDays);
  const engine = input.engine?.trim() || null;
  const setId = input.setId?.trim() || null;
  const windowDays = periodDays * 2;

  const allSets = await listNeuroPromptSets(db, input.projectId);
  const sets = setId ? allSets.filter((set) => set.id === setId) : allSets;
  const setInfos: NeuroPromptSetInfo[] = sets.map((set) => ({
    id: set.id,
    name: set.name,
    brand: set.brand,
    domain: set.domain,
    region: set.region,
  }));

  const latestRows = await listLatestNeuroPromptChecks(db, {
    projectId: input.projectId,
    days: windowDays,
    ...(setId ? { setId } : {}),
    ...(engine ? { engine } : {}),
  });
  const latestChecks: PromptCheckLite[] = latestRows.map(toPromptCheckLite);

  const promptMeta = new Map<string, { text: string; setName: string }>();
  const promptSetId = new Map<string, string>();
  const promptPhrases = new Map<string, { text: string; variations: string[]; setId: string }>();
  for (const set of sets) {
    const prompts = await listNeuroPrompts(db, set.id, 10_000);
    for (const prompt of prompts) {
      promptMeta.set(prompt.id, { text: prompt.text, setName: set.name });
      promptSetId.set(prompt.id, set.id);
      promptPhrases.set(prompt.id, {
        text: prompt.text,
        variations: prompt.variations ?? [],
        setId: set.id,
      });
    }
  }

  const now = Date.now();
  const currentFrom = new Date(now - periodDays * DAY_MS);
  const prevFrom = new Date(now - 2 * periodDays * DAY_MS);
  const scope = {
    projectId: input.projectId,
    ...(setId ? { setId } : {}),
    ...(engine ? { engine } : {}),
  };
  const [currentRows, prevRows, metricRows] = await Promise.all([
    aggregateNeuroPromptWindows(db, { ...scope, from: currentFrom, to: new Date(now) }),
    aggregateNeuroPromptWindows(db, { ...scope, from: prevFrom, to: currentFrom }),
    listNeuroMetricsDaily(db, {
      projectId: input.projectId,
      since: new Date(now - windowDays * DAY_MS).toISOString().slice(0, 10),
      ...(setId ? { setId } : {}),
      ...(engine ? { engines: [engine] } : {}),
      limit: 10_000,
    }),
  ]);
  const toWindowMap = (rows: typeof currentRows) =>
    new Map(rows.map((row) => [row.promptId, { ok: row.ok, mentioned: row.mentioned }]));

  // Частоты: все фразы промптов и вариаций одним запросом.
  const phraseKeys = new Set<string>();
  for (const entry of promptPhrases.values()) {
    phraseKeys.add(normalizePhraseKey(entry.text));
    for (const variation of entry.variations) phraseKeys.add(normalizePhraseKey(variation));
  }
  const wordstatRows = await getWordstatPhraseRows(db, [...phraseKeys]);
  const rowsByKey = new Map<string, WordstatFreqRow[]>();
  for (const row of wordstatRows) {
    const freqRow: WordstatFreqRow = {
      phraseKey: row.phraseKey,
      region: row.region,
      freqType: row.freqType,
      shows: row.shows,
      collectedAt: row.collectedAt.getTime(),
    };
    const list = rowsByKey.get(row.phraseKey) ?? [];
    list.push(freqRow);
    rowsByKey.set(row.phraseKey, list);
  }
  const setById = new Map(setInfos.map((set) => [set.id, set]));
  const wordstatByPhrase = new Map<string, number>();
  for (const entry of promptPhrases.values()) {
    const prefs = preferredFreqRegions(
      setById.get(entry.setId)?.region,
      input.projectRegion,
    );
    const candidates = [entry.text, ...entry.variations].map(normalizePhraseKey);
    let best: number | null = null;
    for (const key of candidates) {
      const shows = pickWordstatShows(rowsByKey.get(key) ?? [], prefs);
      if (shows !== null && (best === null || shows > best)) best = shows;
    }
    if (best !== null) wordstatByPhrase.set(normalizePhraseKey(entry.text), best);
  }

  const slices = engineSlices(metricRows);
  return buildNeuroDashboardModel({
    periodDays,
    sets: setInfos,
    latestChecks,
    currentWindow: toWindowMap(currentRows),
    prevWindow: toWindowMap(prevRows),
    engineCurrent: slices.current,
    enginePrevious: slices.previous,
    wordstatByPhrase,
    promptMeta,
  });
}

// Типы для внешних вызовов — реэкспорт, чтобы page.tsx не тянул @seo/neuro.
export type { EngineMetricDelta, WeightedVisibility };
