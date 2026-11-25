import { sql } from "drizzle-orm";
import { chunkArray } from "@seo/shared";
import type { Database } from "../client";
import { keywordSets, keywords, queryMetrics, wordstatResults } from "../schema/index";

/**
 * Наборы ключевых фраз (§5.4): F-T1-06 сохраняет результат лемма-группировки
 * как `keyword_sets` + `keywords`. Источник — `manual` для инструмента, который
 * группирует присланный список.
 */

export interface KeywordInsert {
  phrase: string;
  /** Маска лемм — ключ группировки; пишется в `keywords.lemma_key`. */
  lemmaKey?: string | null;
}

export interface SaveKeywordSetInput {
  projectId: string;
  name: string;
  source?: "manual" | "import" | "suggest" | "wordstat" | "webmaster" | "gsc" | "competitor";
  keywords: readonly KeywordInsert[];
}

export interface SavedKeywordSet {
  setId: string;
  inserted: number;
}

const CHUNK = 1_000;

export async function saveKeywordSet(
  db: Database,
  input: SaveKeywordSetInput,
): Promise<SavedKeywordSet> {
  return db.transaction(async (tx) => {
    const [set] = await tx
      .insert(keywordSets)
      .values({
        projectId: input.projectId,
        name: input.name,
        source: input.source ?? "manual",
      })
      .returning({ id: keywordSets.id });
    if (!set) throw new Error("keyword set insert returned no row");

    let inserted = 0;
    for (let offset = 0; offset < input.keywords.length; offset += CHUNK) {
      const chunk = input.keywords.slice(offset, offset + CHUNK);
      if (chunk.length === 0) continue;
      const rows = await tx
        .insert(keywords)
        .values(
          chunk.map((entry) => ({
            setId: set.id,
            phrase: entry.phrase,
            lemmaKey: entry.lemmaKey ?? null,
          })),
        )
        // Уникальность (set, md5(lower(phrase)), region, engine): повтор фразы
        // внутри одного набора — не ошибка, а дубль, который отбрасываем.
        .onConflictDoNothing()
        .returning({ id: keywords.id });
      inserted += rows.length;
    }

    return { setId: set.id, inserted };
  });
}

export interface QueryMetricRecord {
  keywordId: string;
  region: string;
  intent: string | null;
  /** 0..1: выдача меняется от региона. */
  geoDependence: number | null;
  localization: string | null;
  /** 0..100. */
  commerciality: number | null;
  /** 0..100, §17.2. */
  competition: number | null;
  themeWords: readonly string[];
  checkedAt: Date;
}

/**
 * F-T2-09: upsert `query_metrics` по ключу `(keyword_id, region)`.
 * Повторный анализ той же фразы в том же регионе обновляет строку, а не
 * добавляет вторую: `query_metrics_pk` — уникальный индекс.
 */
export async function saveQueryMetrics(
  db: Database,
  rows: readonly QueryMetricRecord[],
): Promise<number> {
  if (rows.length === 0) return 0;
  let written = 0;
  for (const chunk of chunkArray(rows, CHUNK)) {
    const inserted = await db
      .insert(queryMetrics)
      .values(
        chunk.map((row) => ({
          keywordId: row.keywordId,
          region: row.region,
          intent: row.intent,
          geoDependence: row.geoDependence,
          localization: row.localization,
          commerciality: row.commerciality,
          competition: row.competition,
          themeWords: [...row.themeWords],
          checkedAt: row.checkedAt,
        })),
      )
      .onConflictDoUpdate({
        target: [queryMetrics.keywordId, queryMetrics.region],
        set: {
          intent: sql`excluded.intent`,
          geoDependence: sql`excluded.geo_dependence`,
          localization: sql`excluded.localization`,
          commerciality: sql`excluded.commerciality`,
          competition: sql`excluded.competition`,
          themeWords: sql`excluded.theme_words`,
          checkedAt: sql`excluded.checked_at`,
        },
      })
      .returning({ id: queryMetrics.keywordId });
    written += inserted.length;
  }
  return written;
}

/** Одна запись частотности Wordstat (глобальный кэш, §5.8). */
export interface WordstatFrequencyEntry {
  phrase: string;
  region: string;
  freqType: string;
  shows: number;
}

/** Запись в wordstat_results: проект сейчас + originProjectRef (проект на стороне сбора). */
export interface SaveWordstatFrequenciesInput {
  projectId: string | null;
  originProjectRef: string;
  entries: readonly WordstatFrequencyEntry[];
}

/**
 * Добавляет строки в wordstat_results. Повтор фразы в том же регионе —
 * допустим: данные из браузерного источника могут быть свежее, а агрегат
 * (clusters) работает по повторным добавлениям.
 */
export async function saveWordstatFrequencies(
  db: Database,
  input: SaveWordstatFrequenciesInput,
): Promise<number> {
  if (input.entries.length === 0) return 0;
  const rows = input.entries.map((entry) => ({
    projectId: input.projectId,
    originProjectRef: input.originProjectRef,
    phrase: entry.phrase,
    region: entry.region,
    freqType: entry.freqType,
    shows: entry.shows,
    source: "agent" as const,
    collectedAt: new Date(),
  }));
  const inserted = await db
    .insert(wordstatResults)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: wordstatResults.id });
  return inserted.length;
}
