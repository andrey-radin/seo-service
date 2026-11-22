import type { DomainStore } from "./store";

/**
 * PH-01, волна 2: чтение частотности для LLM-рубрик (`seo-metatags`,
 * `seo-topics`). Частоты не собираются заново: источник — только глобальный
 * кэш `wordstat_results` (§5.8). Сбор ждёт EXT-01, поэтому пустой кэш — не
 * ошибка, а честный «данных нет» с пометкой (§28.8).
 */

export interface WordstatCacheRow {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface WordstatCacheState {
  requested: boolean;
  rows: WordstatCacheRow[];
  note: string | null;
}

export interface LoadWordstatInput {
  useWordstat: boolean;
  phrases: readonly string[];
  region: string;
}

export async function loadWordstatCache(
  store: DomainStore,
  input: LoadWordstatInput,
): Promise<WordstatCacheState> {
  if (!input.useWordstat) {
    return { requested: false, rows: [], note: null };
  }
  if (input.phrases.length === 0) {
    return {
      requested: true,
      rows: [],
      note: "Семантическое ядро пустое — частотность Wordstat не запрашивалась",
    };
  }
  const rows = await store.listWordstatFrequencies({
    phrases: input.phrases,
    region: input.region,
    limit: 500,
  });
  return {
    requested: true,
    rows: rows.map((row) => ({
      phrase: row.phrase,
      shows: row.shows,
      freqType: row.freqType,
    })),
    note:
      rows.length === 0
        ? "Частотность Wordstat недоступна: в кэше нет данных (сбор ждёт EXT-01) — запросы не ранжированы по частоте"
        : null,
  };
}

/** Карта «фраза в нижнем регистре → частота» для честной подстановки в отчёт. */
export function frequencyByPhrase(
  rows: readonly WordstatCacheRow[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const key = row.phrase.trim().toLowerCase();
    // Одна фраза/регион — одна строка; при дублях берём максимум показов.
    const current = map.get(key);
    if (current === undefined || row.shows > current) map.set(key, row.shows);
  }
  return map;
}
