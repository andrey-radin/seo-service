import { sql } from "drizzle-orm";
import type { Database } from "../client";
import { embeddingVectors } from "../schema/index";

/**
 * F-T3-02: хранение и поиск векторов в pgvector. Вектор — это лексическая
 * подпись лемм (локальный провайдер) или вывод внешней модели; в обоих случаях
 * запись привязана к (`project_id`, `doc_ref`) и версии провайдера.
 */

export interface EmbeddingRecord {
  docRef: string;
  kind: string;
  title: string;
  contentHash: string;
  embedding: readonly number[];
}

export interface ReplaceEmbeddingsInput {
  projectId: string;
  model: string;
  rows: readonly EmbeddingRecord[];
  /** Если задан — удаляются только векторы этого kind (page/doc не затирают друг друга). */
  kind?: string;
}

/** Идемпотентная замена: старые векторы этой модели (и kind, если задан) проекта удаляются. */
export async function replaceProjectEmbeddings(
  db: Database,
  input: ReplaceEmbeddingsInput,
): Promise<number> {
  return db.transaction(async (tx) => {
    const kindFilter = input.kind === undefined ? sql`TRUE` : sql`${embeddingVectors.kind} = ${input.kind}`;
    await tx
      .delete(embeddingVectors)
      .where(
        sql`${embeddingVectors.projectId} = ${input.projectId} AND ${embeddingVectors.model} = ${input.model} AND ${kindFilter}`,
      );
    for (let offset = 0; offset < input.rows.length; offset += 200) {
      const chunk = input.rows.slice(offset, offset + 200);
      await tx.insert(embeddingVectors).values(
        chunk.map((row) => ({
          projectId: input.projectId,
          docRef: row.docRef,
          kind: row.kind,
          title: row.title,
          contentHash: row.contentHash,
          model: input.model,
          embedding: [...row.embedding],
        })),
      );
    }
    return input.rows.length;
  });
}

export interface EmbeddingSimilarityRow {
  docRef: string;
  similarity: number;
}

/** Косинусный top-K поиск через HNSW-индекс (`vector_cosine_ops`). */
export async function searchProjectEmbeddings(
  db: Database,
  input: {
    projectId: string;
    model: string;
    embedding: readonly number[];
    limit?: number;
    /** Ограничить поиск векторами конкретного kind (напр. "page"). */
    kind?: string;
  },
): Promise<EmbeddingSimilarityRow[]> {
  const literal = `[${input.embedding.join(",")}]`;
  const kindFilter = input.kind === undefined ? sql`TRUE` : sql`AND kind = ${input.kind}`;
  const result = await db.execute(sql`
    SELECT doc_ref AS "docRef",
           1 - (embedding <=> ${literal}::vector) AS similarity
    FROM embedding_vectors
    WHERE project_id = ${input.projectId} AND model = ${input.model} ${kindFilter}
    ORDER BY embedding <=> ${literal}::vector
    LIMIT ${input.limit ?? 12}
  `);
  return (result.rows as Array<{ docRef: string; similarity: string | number }>).map((row) => ({
    docRef: row.docRef,
    similarity: Number(row.similarity),
  }));
}

export async function hasProjectEmbeddings(
  db: Database,
  projectId: string,
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT 1 AS ok FROM embedding_vectors
    WHERE project_id = ${projectId} LIMIT 1
  `);
  return result.rows.length > 0;
}
