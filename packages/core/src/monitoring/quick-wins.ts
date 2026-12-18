/**
 * «Быстрые победы»: ключевые слова, которые уже ранжируются нашими страницами
 * на позициях 11–30 — дотянуть до ТОП-10 дешевле, чем выводить новые.
 *
 * Чистая функция над срезами позиций: последний срез каждой серии
 * (keyword+engine+region+device) в окне, лучший (минимальный) срез по
 * keywordId+engine для выбора URL и позиции.
 */

export interface QuickWinSnapshot {
  keywordId: string;
  phrase: string;
  /** YYYY-MM-DD. */
  date: string;
  engine: string;
  region: string;
  device: string;
  organicPosition: number | null;
  ourUrls: readonly string[];
}

export interface QuickWin {
  keywordId: string;
  phrase: string;
  engine: string;
  region: string;
  device: string;
  /** Лучшая позиция последнего среза серии. */
  position: number;
  /** Позиция на предыдущем срезе той же серии (для динамики). */
  previousPosition: number | null;
  /** Наш URL, который ранжируется по запросу. */
  url: string;
}

export interface QuickWinsResult {
  /** Отсортировано по позиции asc, затем по фразе. */
  wins: QuickWin[];
  /** Сколько серий попало в зону 11–30. */
  total: number;
}

export const QUICK_WINS_DEFAULTS = {
  minPosition: 11,
  maxPosition: 30,
  maxWins: 50,
} as const;

function seriesKey(snapshot: QuickWinSnapshot): string {
  return [snapshot.keywordId, snapshot.engine, snapshot.region, snapshot.device].join("|");
}

export function buildQuickWins(
  snapshots: readonly QuickWinSnapshot[],
  options: { now?: Date; windowDays?: number; maxWins?: number } = {},
): QuickWinsResult {
  const windowDays = options.windowDays ?? 56;
  const maxWins = options.maxWins ?? QUICK_WINS_DEFAULTS.maxWins;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - windowDays * 86_400_000).toISOString().slice(0, 10);

  const bySeries = new Map<string, QuickWinSnapshot[]>();
  for (const snapshot of snapshots) {
    if (snapshot.date < cutoff) continue;
    const key = seriesKey(snapshot);
    const list = bySeries.get(key);
    if (list) list.push(snapshot);
    else bySeries.set(key, [snapshot]);
  }

  const wins: QuickWin[] = [];
  for (const list of bySeries.values()) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    const current = sorted[sorted.length - 1];
    if (!current) continue;
    const position = current.organicPosition;
    const url = current.ourUrls[0];
    if (
      position === null ||
      position < QUICK_WINS_DEFAULTS.minPosition ||
      position > QUICK_WINS_DEFAULTS.maxPosition ||
      !url
    ) {
      continue;
    }
    const previous = [...sorted].reverse().find((row) => row.date < current.date) ?? null;
    wins.push({
      keywordId: current.keywordId,
      phrase: current.phrase,
      engine: current.engine,
      region: current.region,
      device: current.device,
      position,
      previousPosition: previous?.organicPosition ?? null,
      url,
    });
  }

  wins.sort(
    (a, b) =>
      a.position - b.position ||
      a.phrase.localeCompare(b.phrase, "ru") ||
      a.keywordId.localeCompare(b.keywordId),
  );

  return { wins: wins.slice(0, maxWins), total: wins.length };
}
