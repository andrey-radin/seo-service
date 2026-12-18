import { lemmatizePhrase, RU_STOPWORDS, tokenize } from "@seo/shared";

/**
 * Текстовые метрики (§17.11). Все формулы зафиксированы здесь и покрыты тестами;
 * калибровка порогов — спайк F3 с владельцем (§17.11), в коде живут только формулы.
 *
 *   классическая тошнота = f_max                     (макс. частота леммы)
 *   академическая        = sqrt(f_max)
 *   водность             = |{токены-стоп-слова}| / |{токены}|
 *   заспамленность       = |{токены с f(лемма) > norm}| / |{токены}|
 */

export const TEXT_METRICS_VERSION = "1.0.0";

export interface TextMetricsOptions {
  /** Норма повторов леммы: всё сверх неё считается заспамленностью. */
  repeatNorm?: number;
  /** Размер шингла для уникальности/близости (3–5 по ТЗ §17.11). */
  shingleSize?: number;
  /** Минимальная длина токена для метрик (по умолчанию 2). */
  minTokenLength?: number;
}

export interface LemmaFrequency {
  lemma: string;
  count: number;
  share: number;
}

export interface TextMetrics {
  charsWithSpaces: number;
  charsWithoutSpaces: number;
  words: number;
  sentences: number;
  avgWordLength: number;
  avgSentenceLength: number;
  uniqueLemmas: number;
  /** Максимальная частота одной леммы (абсолютная). */
  maxLemmaFrequency: number;
  /** Классическая тошнота: f_max. */
  classicNausea: number;
  /** Академическая тошнота: sqrt(f_max). */
  academicNausea: number;
  /** Водность, доля [0..1]. */
  wateriness: number;
  /** Заспамленность, доля [0..1]. */
  spamminess: number;
  /** Внутренняя уникальность по шинглам, доля [0..1]. */
  internalUniqueness: number;
  topLemmas: LemmaFrequency[];
  stopwordTokens: number;
  totalTokens: number;
  shingles: number;
  uniqueShingles: number;
  version: string;
}

const SENTENCE_SPLIT = /[.!?…]+(?=\s|$)/u;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Леммы текста — тот же путь, что и в `analyzeText` (tokenize → lemma),
 * вынесен отдельно, чтобы сравнение с корпусом считало ровно те же шинглы.
 */
export function textLemmas(text: string, minTokenLength = 2): string[] {
  return tokenize(text)
    .filter((token) => token.length >= minTokenLength)
    .map((token) => lemmatizePhrase(token, { minLength: minTokenLength }).lemmas[0] ?? token);
}

export function splitSentences(text: string): string[] {
  return text
    .split(SENTENCE_SPLIT)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function countCharsWithoutSpaces(text: string): number {
  return text.replace(/\s+/gu, "").length;
}

export function lemmaFrequencies(lemmas: readonly string[]): LemmaFrequency[] {
  const counts = new Map<string, number>();
  for (const lemma of lemmas) {
    if (!lemma) continue;
    counts.set(lemma, (counts.get(lemma) ?? 0) + 1);
  }
  const total = lemmas.length || 1;
  return [...counts.entries()]
    .map(([lemma, count]) => ({ lemma, count, share: round4(count / total) }))
    .sort((a, b) => b.count - a.count || a.lemma.localeCompare(b.lemma));
}

/** Шинглы из последовательности лемм: порядок важен, границы предложений — нет. */
export function buildShingles(lemmas: readonly string[], size = 3): string[] {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`Invalid shingle size: ${size}`);
  }
  if (lemmas.length < size) {
    return lemmas.length > 0 ? [lemmas.join(" ")] : [];
  }
  const shingles: string[] = [];
  for (let index = 0; index + size <= lemmas.length; index += 1) {
    shingles.push(lemmas.slice(index, index + size).join(" "));
  }
  return shingles;
}

export function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 1;
  let intersection = 0;
  for (const value of left) {
    if (right.has(value)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : round4(intersection / union);
}

export interface CorpusComparison {
  shingleSize: number;
  /** Jaccard с объединённым корпусом. */
  jaccardVsCorpus: number;
  /** Максимальное совпадение с отдельным документом корпуса (near-dup). */
  maxJaccardVsDocument: number;
  /** Индекс документа с максимальным совпадением, -1 если корпус пуст. */
  closestDocumentIndex: number;
}

/** Сравнение с «своим корпусом» (остальные страницы сайта, §17.11). */
export function compareWithCorpus(
  textLemmas: readonly string[],
  corpusLemmas: readonly (readonly string[])[],
  shingleSize = 3,
): CorpusComparison {
  const own = new Set(buildShingles(textLemmas, shingleSize));
  const corpusShingles = corpusLemmas.map((doc) => new Set(buildShingles(doc, shingleSize)));
  const union = new Set(own);
  for (const doc of corpusShingles) {
    for (const shingle of doc) union.add(shingle);
  }

  let best = 0;
  let bestIndex = -1;
  corpusShingles.forEach((doc, index) => {
    const score = jaccard(own, doc);
    if (score > best) {
      best = score;
      bestIndex = index;
    }
  });

  return {
    shingleSize,
    jaccardVsCorpus: jaccard(own, union),
    maxJaccardVsDocument: best,
    closestDocumentIndex: bestIndex,
  };
}

export function analyzeText(text: string, options: TextMetricsOptions = {}): TextMetrics {
  const repeatNorm = options.repeatNorm ?? 1;
  const shingleSize = options.shingleSize ?? 3;
  const minTokenLength = options.minTokenLength ?? 2;

  const tokens = tokenize(text).filter((token) => token.length >= minTokenLength);
  const lemmas = textLemmas(text, minTokenLength);
  const sentences = splitSentences(text);
  const words = tokens.length;

  const freqs = lemmaFrequencies(lemmas);
  const maxLemmaFrequency = freqs[0]?.count ?? 0;

  const stopwordTokens = tokens.filter((token) => RU_STOPWORDS.has(token)).length;
  const repeatedTokens = (() => {
    const counts = new Map<string, number>();
    let repeated = 0;
    for (const lemma of lemmas) {
      const next = (counts.get(lemma) ?? 0) + 1;
      counts.set(lemma, next);
      if (next > repeatNorm) repeated += 1;
    }
    return repeated;
  })();

  const shingles = buildShingles(lemmas, shingleSize);
  const uniqueShingles = new Set(shingles).size;

  return {
    charsWithSpaces: text.length,
    charsWithoutSpaces: countCharsWithoutSpaces(text),
    words,
    sentences: sentences.length,
    avgWordLength: words > 0 ? round4(countCharsWithoutSpaces(text) / words) : 0,
    avgSentenceLength: sentences.length > 0 ? round4(words / sentences.length) : 0,
    uniqueLemmas: freqs.length,
    maxLemmaFrequency,
    classicNausea: maxLemmaFrequency,
    academicNausea: round4(Math.sqrt(maxLemmaFrequency)),
    wateriness: words > 0 ? round4(stopwordTokens / words) : 0,
    spamminess: words > 0 ? round4(repeatedTokens / words) : 0,
    internalUniqueness: shingles.length > 0 ? round4(uniqueShingles / shingles.length) : 1,
    topLemmas: freqs.slice(0, 20),
    stopwordTokens,
    totalTokens: words,
    shingles: shingles.length,
    uniqueShingles,
    version: TEXT_METRICS_VERSION,
  };
}

/**
 * Пороговые флаги — отдельно от формул: пороги приходят из scoring_config,
 * формулы остаются неизменными (сопоставимость истории).
 */
export interface TextThresholds {
  waterMax: number;
  nauseaMax: number;
  academicNauseaMax: number;
  spamMax: number;
  minInternalUniqueness: number;
}

export interface TextFlags {
  waterinessHigh: boolean;
  nauseaHigh: boolean;
  academicNauseaHigh: boolean;
  spamminessHigh: boolean;
  lowUniqueness: boolean;
}

export function evaluateTextFlags(metrics: TextMetrics, thresholds: TextThresholds): TextFlags {
  return {
    waterinessHigh: metrics.wateriness * 100 > thresholds.waterMax,
    nauseaHigh: metrics.classicNausea > thresholds.nauseaMax,
    academicNauseaHigh: metrics.academicNausea > thresholds.academicNauseaMax,
    spamminessHigh: metrics.spamminess * 100 > thresholds.spamMax,
    lowUniqueness: metrics.internalUniqueness < thresholds.minInternalUniqueness,
  };
}
