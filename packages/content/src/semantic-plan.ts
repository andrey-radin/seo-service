export type SemanticIntent = "informational" | "commercial" | "transactional" | "navigational" | "unknown";

export interface SemanticPlanningRow {
  phrase: string;
  source: string;
  collectedAt: Date;
  shows: number | null;
  intent?: string | null;
  commerciality?: number | null;
  competition?: number | null;
  used?: boolean;
}

export interface SemanticPagePlanEntry {
  phrase: string;
  intent: SemanticIntent;
  priority: 1 | 2 | 3;
  score: number;
  shows: number;
  source: string;
  collectedAt: string;
  reason: string;
}

export interface SemanticPagePlanExcluded {
  phrase: string;
  reason: "empty" | "already_used" | "stale" | "shows_unavailable" | "below_min_shows";
}

export interface SemanticPagePlan {
  entries: SemanticPagePlanEntry[];
  excluded: SemanticPagePlanExcluded[];
  summary: {
    considered: number;
    included: number;
    excluded: number;
    stale: number;
    lowShows: number;
    used: number;
    merged: number;
  };
}

export interface SemanticPagePlanOptions {
  now: Date;
  maxLagDays?: number;
  minShows?: number;
  limit?: number;
}

const INTENTS = new Set<SemanticIntent>([
  "informational",
  "commercial",
  "transactional",
  "navigational",
  "unknown",
]);

function normalizePhrase(value: string): string {
  return value.toLocaleLowerCase("ru-RU").replace(/\s+/gu, " ").trim();
}

function inferIntent(value: string | null | undefined, phrase: string): SemanticIntent {
  if (value && INTENTS.has(value as SemanticIntent)) return value as SemanticIntent;
  if (/(?:купить|заказать|цена|стоимость|услуг|прайс)/iu.test(phrase)) return "commercial";
  if (/(?:скачать|вход|регистрация|личный кабинет)/iu.test(phrase)) return "transactional";
  if (/(?:что такое|как|почему|зачем|руководство|инструкция)/iu.test(phrase)) return "informational";
  return "unknown";
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function priorityFor(score: number): 1 | 2 | 3 {
  if (score >= 70) return 1;
  if (score >= 55) return 2;
  return 3;
}

/**
 * Build a deterministic page plan from measured query data. Unknown demand is
 * excluded rather than invented; already-used queries cannot create a second
 * owner for the same intent.
 */
export function buildSemanticPagePlan(
  rows: readonly SemanticPlanningRow[],
  options: SemanticPagePlanOptions,
): SemanticPagePlan {
  const maxLagDays = options.maxLagDays ?? 7;
  const minShows = options.minShows ?? 3;
  const limit = options.limit ?? 50;
  const staleBefore = options.now.getTime() - maxLagDays * 86_400_000;
  const excluded = new Map<string, SemanticPagePlanExcluded>();
  const candidates = new Map<string, SemanticPlanningRow[]>();
  let stale = 0;
  let lowShows = 0;
  let used = 0;
  let validRows = 0;

  const exclude = (phrase: string, reason: SemanticPagePlanExcluded["reason"]): void => {
    const key = normalizePhrase(phrase) || phrase;
    const current = excluded.get(key);
    if (!current || current.reason === "empty") excluded.set(key, { phrase: key, reason });
  };

  for (const row of rows) {
    const phrase = normalizePhrase(row.phrase);
    if (!phrase) {
      exclude(row.phrase, "empty");
      continue;
    }
    if (row.used) {
      used += 1;
      exclude(phrase, "already_used");
      continue;
    }
    if (!Number.isFinite(row.collectedAt.getTime()) || row.collectedAt.getTime() < staleBefore) {
      stale += 1;
      exclude(phrase, "stale");
      continue;
    }
    if (row.shows === null || !Number.isFinite(row.shows)) {
      exclude(phrase, "shows_unavailable");
      continue;
    }
    if (row.shows < minShows) {
      lowShows += 1;
      exclude(phrase, "below_min_shows");
      continue;
    }
    validRows += 1;
    const group = candidates.get(phrase);
    if (group) group.push(row);
    else candidates.set(phrase, [row]);
  }

  const entries: SemanticPagePlanEntry[] = [];
  for (const [phrase, group] of candidates) {
    const best = [...group].sort((left, right) =>
      right.collectedAt.getTime() - left.collectedAt.getTime()
      || Number(right.shows ?? 0) - Number(left.shows ?? 0)
      || left.source.localeCompare(right.source),
    )[0]!;
    const shows = Number(best.shows);
    const commerciality = Math.max(0, Math.min(100, Number(best.commerciality ?? 0)));
    const competition = Math.max(0, Math.min(100, Number(best.competition ?? 0)));
    const score = round(Math.log10(shows + 1) * 20 + commerciality * 0.5 - competition * 0.3);
    entries.push({
      phrase,
      intent: inferIntent(best.intent, phrase),
      priority: priorityFor(score),
      score,
      shows,
      source: best.source,
      collectedAt: best.collectedAt.toISOString(),
      reason: group.length > 1 ? `merged ${group.length} measured rows` : "measured demand",
    });
  }

  entries.sort((left, right) =>
    right.score - left.score
    || right.shows - left.shows
    || left.phrase.localeCompare(right.phrase),
  );

  const excludedRows = [...excluded.values()].sort((left, right) => left.phrase.localeCompare(right.phrase));
  return {
    entries: entries.slice(0, Math.max(0, limit)),
    excluded: excludedRows,
    summary: {
      considered: rows.length,
      included: Math.min(entries.length, Math.max(0, limit)),
      excluded: excludedRows.length,
      stale,
      lowShows,
      used,
      merged: validRows - candidates.size,
    },
  };
}
