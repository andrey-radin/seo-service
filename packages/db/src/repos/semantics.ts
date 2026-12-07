import { sql, type SQL } from "drizzle-orm";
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

export interface SemanticPlanningRecord {
  phrase: string;
  source: string;
  collectedAt: Date;
  shows: number | null;
  intent: string | null;
  commerciality: number | null;
  competition: number | null;
  used: boolean;
}

/**
 * Measured queries for content planning. Wordstat supplies demand, query_metrics
 * supplies intent/commerciality, and existing targets/claims mark used phrases.
 * Rows without either measured source are omitted instead of inventing demand.
 */
export async function listSemanticPlanningRows(
  db: Database,
  input: { projectId: string; region: string },
): Promise<SemanticPlanningRecord[]> {
  const result = await db.execute<{
    phrase: string;
    source: string;
    collectedAt: Date;
    shows: number | string | null;
    intent: string | null;
    commerciality: number | string | null;
    competition: number | string | null;
    used: boolean;
  }>(sql`
    SELECT k.phrase AS phrase,
           coalesce(w.source, 'query_metrics') AS source,
           coalesce(w.collected_at, q.checked_at) AS "collectedAt",
           w.shows AS shows,
           q.intent AS intent,
           q.commerciality AS "commerciality",
           q.competition AS competition,
           (
             EXISTS (SELECT 1 FROM keyword_targets kt WHERE kt.keyword_id = k.id)
             OR EXISTS (
               SELECT 1
               FROM content_keyword_claims ckc
               JOIN content_versions cv ON cv.id = ckc.version_id AND cv.workspace_id = ckc.workspace_id
               JOIN content_items ci ON ci.id = cv.item_id AND ci.workspace_id = cv.workspace_id
               WHERE ci.project_id = ${input.projectId}
                 AND lower(ckc.phrase) = lower(k.phrase)
             )
           ) AS used
    FROM keywords k
    JOIN keyword_sets ks ON ks.id = k.set_id
    LEFT JOIN LATERAL (
      SELECT wr.source, wr.shows, wr.collected_at
      FROM wordstat_results wr
      WHERE wr.phrase = k.phrase
        AND wr.region = ${input.region}
        AND (wr.project_id = ${input.projectId} OR wr.project_id IS NULL)
      ORDER BY wr.collected_at DESC, wr.id DESC
      LIMIT 1
    ) w ON true
    LEFT JOIN query_metrics q ON q.keyword_id = k.id AND q.region = ${input.region}
    WHERE ks.project_id = ${input.projectId}
      AND (w.source IS NOT NULL OR q.keyword_id IS NOT NULL)
    ORDER BY k.phrase, k.id
  `);

  return result.rows.map((row) => ({
    phrase: row.phrase,
    source: row.source,
    collectedAt: row.collectedAt,
    shows: row.shows === null ? null : Number(row.shows),
    intent: row.intent,
    commerciality: row.commerciality === null ? null : Number(row.commerciality),
    competition: row.competition === null ? null : Number(row.competition),
    used: row.used,
  }));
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

/** Строка частот wordstat по нормализованному ключу фразы (все регионы). */
export interface WordstatPhraseRow {
  phraseKey: string;
  region: string;
  freqType: string;
  shows: number;
  collectedAt: Date;
}

/**
 * Частоты для произвольных фраз (напр. текстов нейро-промптов). Кэш
 * глобальный — фильтра по проекту нет, как в остальных чтениях
 * wordstat_results. Нормализация на стороне SQL зеркалит
 * normalizePhraseKey из @seo/neuro: lower + схлопывание пробелов.
 */
export async function getWordstatPhraseRows(
  db: Database,
  phraseKeys: readonly string[],
): Promise<WordstatPhraseRow[]> {
  if (phraseKeys.length === 0) return [];
  // sql.join: drizzle разворачивает массив-параметр в row-конструктор,
  // поэтому список фраз собираем как отдельные bind-параметры.
  const keyList: SQL[] = phraseKeys.map((key) => sql`${key}`);
  const result = await db.execute(sql`
    SELECT regexp_replace(lower(w.phrase), '\s+', ' ', 'g') AS "phraseKey",
           w.region,
           w.freq_type AS "freqType",
           w.shows,
           w.collected_at AS "collectedAt"
    FROM wordstat_results w
    WHERE regexp_replace(lower(w.phrase), '\s+', ' ', 'g') IN (${sql.join(keyList, sql`, `)})
  `);
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    phraseKey: row.phraseKey as string,
    region: row.region as string,
    freqType: row.freqType as string,
    shows: Number(row.shows),
    collectedAt: new Date(row.collectedAt as string | Date),
  }));
}
