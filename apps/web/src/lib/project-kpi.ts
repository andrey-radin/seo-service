export interface KpiTrafficRow {
  date: string;
  sessions: number;
  users: number;
  goals: Record<string, number>;
}

export interface KpiPositionRow {
  keywordId: string;
  phrase: string;
  date: string;
  organicPosition: number | null;
}

export interface ProjectKpiSummary {
  traffic: {
    currentSessions: number | null;
    previousSessions: number | null;
    sessionsDeltaPct: number | null;
    currentUsers: number | null;
    previousUsers: number | null;
    usersDeltaPct: number | null;
    goals: Record<string, number>;
  };
  positions: {
    tracked: number | null;
    top10: number | null;
    averagePosition: number | null;
    previousAveragePosition: number | null;
    improved: number | null;
    declined: number | null;
  };
  notes: string[];
}

const DAY_MS = 86_400_000;

function day(value: string): number {
  return Date.parse(`${value}T00:00:00Z`);
}

function isoDay(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function deltaPct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1_000) / 10;
}

export function buildProjectKpiSummary(input: {
  traffic: readonly KpiTrafficRow[];
  positions: readonly KpiPositionRow[];
  now: Date;
}): ProjectKpiSummary {
  const notes: string[] = [];
  const dates = [...input.traffic.map((row) => row.date), ...input.positions.map((row) => row.date)]
    .filter((value) => Number.isFinite(day(value)))
    .sort();
  const end = dates.at(-1) ? day(dates.at(-1)!) : day(isoDay(input.now.getTime()));
  const currentStart = end - 27 * DAY_MS;
  const previousStart = end - 55 * DAY_MS;
  const previousEnd = end - 28 * DAY_MS;
  const currentTraffic = input.traffic.filter((row) => day(row.date) >= currentStart && day(row.date) <= end);
  const previousTraffic = input.traffic.filter((row) => day(row.date) >= previousStart && day(row.date) <= previousEnd);

  const currentSessions = currentTraffic.length > 0 ? sum(currentTraffic.map((row) => row.sessions)) : null;
  const previousSessions = previousTraffic.length > 0 ? sum(previousTraffic.map((row) => row.sessions)) : null;
  const currentUsers = currentTraffic.length > 0 ? sum(currentTraffic.map((row) => row.users)) : null;
  const previousUsers = previousTraffic.length > 0 ? sum(previousTraffic.map((row) => row.users)) : null;
  const goals: Record<string, number> = {};
  for (const row of currentTraffic) {
    for (const [goal, count] of Object.entries(row.goals)) {
      if (Number.isFinite(count) && count >= 0) goals[goal] = (goals[goal] ?? 0) + count;
    }
  }
  if (currentTraffic.length === 0) notes.push("Метрика: данных за выбранные окна нет.");

  const rowsByKeyword = new Map<string, KpiPositionRow[]>();
  for (const row of input.positions) {
    if (!Number.isFinite(day(row.date))) continue;
    const rows = rowsByKeyword.get(row.keywordId) ?? [];
    rows.push(row);
    rowsByKeyword.set(row.keywordId, rows);
  }
  const latestByKeyword = new Map<string, KpiPositionRow>();
  const previousByKeyword = new Map<string, KpiPositionRow>();
  for (const [keywordId, rows] of rowsByKeyword) {
    rows.sort((left, right) => left.date.localeCompare(right.date) || left.phrase.localeCompare(right.phrase));
    const latest = rows.at(-1);
    const previous = rows.at(-2);
    if (latest) latestByKeyword.set(keywordId, latest);
    if (previous) previousByKeyword.set(keywordId, previous);
  }
  const latestPositions = [...latestByKeyword.values()];
  const ranked = latestPositions.filter((row): row is KpiPositionRow & { organicPosition: number } =>
    row.organicPosition !== null && Number.isFinite(row.organicPosition) && row.organicPosition > 0,
  );
  const tracked = latestPositions.length > 0 ? latestPositions.length : null;
  const top10 = ranked.length > 0 ? ranked.filter((row) => row.organicPosition <= 10).length : null;
  const averagePosition = ranked.length > 0
    ? Math.round((sum(ranked.map((row) => row.organicPosition)) / ranked.length) * 10) / 10
    : null;
  const previousRanked = [...previousByKeyword.values()].filter((row): row is KpiPositionRow & { organicPosition: number } =>
    row.organicPosition !== null && Number.isFinite(row.organicPosition) && row.organicPosition > 0,
  );
  const previousAveragePosition = previousRanked.length > 0
    ? Math.round((sum(previousRanked.map((row) => row.organicPosition)) / previousRanked.length) * 10) / 10
    : null;
  let improved: number | null = null;
  let declined: number | null = null;
  if (previousByKeyword.size > 0) {
    improved = 0;
    declined = 0;
    for (const [keywordId, current] of latestByKeyword) {
      const previous = previousByKeyword.get(keywordId);
      if (!previous || current.organicPosition === null || previous.organicPosition === null) continue;
      if (current.organicPosition < previous.organicPosition) improved += 1;
      if (current.organicPosition > previous.organicPosition) declined += 1;
    }
  }
  if (tracked === null) notes.push("Позиции: снимков пока нет.");
  else notes.push("Позиции: сравниваются два последних снимка каждого запроса.");

  return {
    traffic: {
      currentSessions,
      previousSessions,
      sessionsDeltaPct: deltaPct(currentSessions, previousSessions),
      currentUsers,
      previousUsers,
      usersDeltaPct: deltaPct(currentUsers, previousUsers),
      goals,
    },
    positions: { tracked, top10, averagePosition, previousAveragePosition, improved, declined },
    notes,
  };
}
