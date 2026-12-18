import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { chunkArray } from "@seo/shared";
import type { Database } from "../client";
import { clusterItems, clusters, keywords, keywordSets, wordstatResults } from "../schema/index";

/**
 * F-T2-08 (§17.1): чтение семантики и запись кластеров по ТОП.
 *
 * `clusters` — одна строка на кластер (а не на прогон): именно так устроена
 * ссылка `cluster_items.cluster_id`. Лидер кластера в схеме не хранится — он
 * выводится из частот и попадает в отчёт прогона.
 *
 * `cluster_items.status` различает участника кластера (`clustered`) и фразу,
 * которую не удалось кластеризовать (`unclustered`, bucket «Дозаполнить»).
 */

const INSERT_CHUNK = 1_000;

export interface KeywordRow {
  keywordId: string;
  setId: string;
  phrase: string;
  region: string | null;
  engine: string | null;
  deviceDefault: string | null;
}

/** Фразы набора в порядке добавления (вход кластеризации). */
export async function listKeywordsBySet(
  db: Database,
  setId: string,
  projectId: string,
  limit = 5_000,
): Promise<KeywordRow[]> {
  return db
    .select({
      keywordId: keywords.id,
      setId: keywords.setId,
      phrase: keywords.phrase,
      region: keywords.region,
      engine: keywords.engine,
      deviceDefault: keywords.deviceDefault,
    })
    .from(keywords)
    .innerJoin(keywordSets, eq(keywords.setId, keywordSets.id))
    .where(and(eq(keywords.setId, setId), eq(keywordSets.projectId, projectId)))
    .orderBy(keywords.createdAt)
    .limit(limit);
}

export interface KeywordSetRow {
  id: string;
  name: string;
  source: string;
  createdAt: Date;
}

/** Наборы фраз проекта (для выбора в prompt-ideas и формах). */
export async function listKeywordSets(
  db: Database,
  projectId: string,
  limit = 100,
): Promise<KeywordSetRow[]> {
  return db
    .select({
      id: keywordSets.id,
      name: keywordSets.name,
      source: keywordSets.source,
      createdAt: keywordSets.createdAt,
    })
    .from(keywordSets)
    .where(eq(keywordSets.projectId, projectId))
    .orderBy(desc(keywordSets.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

export interface WordstatFrequencyRow {
  phrase: string;
  region: string;
  freqType: string;
  shows: number;
  collectedAt: Date;
}

export interface ListWordstatFrequenciesInput {
  phrases: readonly string[];
  region: string;
  limit?: number;
}

/**
 * Частоты из глобального кэша Wordstat (§5.8): фильтр по `phrase`+`region`,
 * без `project_id` — после обнуления project_id частота остаётся публичной и
 * переиспользуется другими проектами. Сравнение фраз регистронезависимое.
 */
export async function listWordstatFrequencies(
  db: Database,
  input: ListWordstatFrequenciesInput,
): Promise<WordstatFrequencyRow[]> {
  const lowered = [
    ...new Set(
      input.phrases
        .map((phrase) => phrase.trim().toLowerCase())
        .filter((phrase) => phrase.length > 0),
    ),
  ];
  if (lowered.length === 0) return [];

  const inList = sql.join(
    lowered.map((phrase) => sql`${phrase}`),
    sql`, `,
  );

  return db
    .select({
      phrase: wordstatResults.phrase,
      region: wordstatResults.region,
      freqType: wordstatResults.freqType,
      shows: wordstatResults.shows,
      collectedAt: wordstatResults.collectedAt,
    })
    .from(wordstatResults)
    .where(
      and(
        eq(wordstatResults.region, input.region),
        sql`lower(${wordstatResults.phrase}) in (${inList})`,
      ),
    )
    .limit(input.limit ?? 20_000);
}

export interface ClusterRowInput {
  method: "soft" | "hard";
  /** null — bucket unclustered: у него нет порога, он не кластер. */
  threshold: number | null;
  status: "complete" | "partial";
  keywordIds: readonly string[];
  itemStatus: "clustered" | "unclustered";
}

export interface ReplaceClustersInput {
  projectId: string;
  setId: string | null;
  method: string;
  region: string | null;
  engine: string | null;
  clusters: readonly ClusterRowInput[];
}

export interface ReplaceClustersResult {
  clusters: number;
  items: number;
}

/**
 * Перезапись результата кластеризации для той же комбинации
 * (project, set, method, region, engine): повторный прогон не плодит дубли, а
 * заменяет прошлый результат. `cluster_items` уходят каскадом.
 */
export async function replaceClusters(
  db: Database,
  input: ReplaceClustersInput,
): Promise<ReplaceClustersResult> {
  return db.transaction(async (tx) => {
    const scope = [
      eq(clusters.projectId, input.projectId),
      eq(clusters.method, input.method),
      input.setId === null ? isNull(clusters.setId) : eq(clusters.setId, input.setId),
      input.region === null ? isNull(clusters.region) : eq(clusters.region, input.region),
      input.engine === null ? isNull(clusters.engine) : eq(clusters.engine, input.engine),
    ];
    await tx.delete(clusters).where(and(...scope));

    if (input.clusters.length === 0) return { clusters: 0, items: 0 };

    const inserted = await tx
      .insert(clusters)
      .values(
        input.clusters.map((cluster) => ({
          projectId: input.projectId,
          setId: input.setId,
          method: input.method,
          threshold: cluster.threshold,
          region: input.region,
          engine: input.engine,
          status: cluster.status,
        })),
      )
      .returning({ id: clusters.id });

    const items = input.clusters.flatMap((cluster, index) => {
      const clusterId = inserted[index]?.id;
      if (!clusterId) return [];
      return cluster.keywordIds.map((keywordId) => ({
        clusterId,
        keywordId,
        status: cluster.itemStatus,
      }));
    });

    let written = 0;
    for (const chunk of chunkArray(items, INSERT_CHUNK)) {
      if (chunk.length === 0) continue;
      const rows = await tx.insert(clusterItems).values(chunk).returning({ id: clusterItems.id });
      written += rows.length;
    }

    return { clusters: inserted.length, items: written };
  });
}
