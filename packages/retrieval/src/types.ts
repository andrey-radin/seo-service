/**
 * F-T3-04: фрагмент данных проекта для retrieval.
 *
 * `ref` — стабильная ссылка на источник (`finding:rule`, `position:<phrase>`,
 * `neuro:<engine>`, …). Именно её возвращает модель в цитатах, и именно её
 * проверяет обработчик: ссылка, которой нет в выдаче, отбрасывается, а не
 * попадает в ответ как «источник».
 */

export const RETRIEVAL_KINDS = [
  "crawl",
  "finding",
  "position",
  "filter",
  "neuro",
  "competitor",
  "todo",
  "target",
] as const;

export type RetrievalKind = (typeof RETRIEVAL_KINDS)[number];

export interface RetrievalDoc {
  ref: string;
  kind: RetrievalKind;
  /** Короткий заголовок: он же попадает в цитату. */
  title: string;
  /** Текст фрагмента: по нему считается релевантность и его видит модель. */
  text: string;
}

export interface RetrievalHit extends RetrievalDoc {
  /** BM25-lite; больше — релевантнее. */
  score: number;
}

export interface RetrievalOptions {
  /** Сколько фрагментов отдать модели (по умолчанию 12). */
  topK?: number;
  /** Минимальный балл: 0 — не отсекать (по умолчанию). */
  minScore?: number;
  /**
   * F-T3-02: косинусная близость по `ref` из pgvector. Передаётся вызывающей
   * стороной (чистый домен не знает про БД). Вес 0..1; 0 — чистый BM25.
   */
  vectorScores?: ReadonlyMap<string, number>;
  vectorWeight?: number;
}
