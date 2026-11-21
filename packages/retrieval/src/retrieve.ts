import { RU_STOPWORDS, lemma, tokenize } from "@seo/shared";
import type { RetrievalDoc, RetrievalHit, RetrievalOptions } from "./types";

/**
 * F-T3-04: лексический retrieval по данным проекта.
 *
 * Эмбеддинги (F-T3-02) не используются: по ТЗ провайдер только облачный, а
 * ключа нет. Поэтому поиск честно лексический — BM25 по леммам, без «похожести
 * по смыслу», которой на самом деле нет. Когда появится EmbeddingProvider,
 * сигнатура `retrieve` не меняется: гибридный скор добавляется внутри.
 */

const K1 = 1.2;
const B = 0.75;
const TITLE_BOOST = 1.5;

/** Леммы текста без стоп-слов и односимвольного мусора. */
export function termsOf(text: string): string[] {
  const terms: string[] = [];
  for (const token of tokenize(text)) {
    if (token.length < 2) continue;
    if (RU_STOPWORDS.has(token)) continue;
    const value = lemma(token);
    if (value.length > 0 && !RU_STOPWORDS.has(value)) terms.push(value);
  }
  return terms;
}

function termFrequency(terms: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  return counts;
}

export function retrieve(
  docs: readonly RetrievalDoc[],
  query: string,
  options: RetrievalOptions = {},
): RetrievalHit[] {
  const topK = options.topK ?? 12;
  const minScore = options.minScore ?? 0;
  const queryTerms = [...new Set(termsOf(query))];
  if (queryTerms.length === 0 || docs.length === 0) return [];

  const prepared = docs.map((doc) => {
    const body = termsOf(doc.text);
    const title = termsOf(doc.title);
    return {
      doc,
      titleCounts: termFrequency(title),
      bodyCounts: termFrequency(body),
      length: body.length + title.length,
    };
  });

  const total = prepared.length;
  const avgLength =
    prepared.reduce((sum, entry) => sum + entry.length, 0) / Math.max(1, total);

  const documentFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const entry of prepared) {
      if (entry.bodyCounts.has(term) || entry.titleCounts.has(term)) count += 1;
    }
    documentFrequency.set(term, count);
  }

  const hits: RetrievalHit[] = [];
  for (const entry of prepared) {
    let score = 0;
    const norm = K1 * (1 - B + (B * entry.length) / Math.max(1, avgLength));
    for (const term of queryTerms) {
      const df = documentFrequency.get(term) ?? 0;
      if (df === 0) continue;
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const titleCount = entry.titleCounts.get(term) ?? 0;
      const bodyCount = entry.bodyCounts.get(term) ?? 0;
      if (titleCount === 0 && bodyCount === 0) continue;
      const weighted = bodyCount + titleCount * TITLE_BOOST;
      score += idf * ((weighted * (K1 + 1)) / (weighted + norm));
    }
    if (score > minScore) hits.push({ ...entry.doc, score });
  }

  return hits
    .sort((left, right) => right.score - left.score || left.ref.localeCompare(right.ref))
    .slice(0, topK);
}
