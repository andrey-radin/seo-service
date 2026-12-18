export interface ForecastOption {
  phrase: string;
  queryFrequency: number;
  currentPosition: number | null;
  businessValue: number | null;
  competitorStrength: number | null;
}

export function buildForecastOptions(input: {
  semantics: ReadonlyArray<{ phrase: string; shows: number | null; commerciality?: number | null; competition?: number | null }>;
  positions: ReadonlyArray<{ phrase: string; date: string; organicPosition: number | null }>;
}): ForecastOption[] {
  const latestPositions = new Map<string, { date: string; position: number | null }>();
  for (const row of input.positions) {
    const current = latestPositions.get(row.phrase);
    if (!current || row.date > current.date) latestPositions.set(row.phrase, { date: row.date, position: row.organicPosition });
  }
  const byPhrase = new Map<string, ForecastOption>();
  for (const row of input.semantics) {
    if (row.shows === null || !Number.isFinite(row.shows) || row.shows < 0) continue;
    const position = latestPositions.get(row.phrase);
    byPhrase.set(row.phrase, {
      phrase: row.phrase,
      queryFrequency: row.shows,
      currentPosition: position?.position ?? null,
      businessValue: row.commerciality === null || row.commerciality === undefined ? null : Math.max(0, Math.min(100, row.commerciality)),
      competitorStrength: row.competition === null || row.competition === undefined ? null : Math.max(0, Math.min(100, row.competition)),
    });
  }
  return [...byPhrase.values()].sort((left, right) => right.queryFrequency - left.queryFrequency || left.phrase.localeCompare(right.phrase));
}
