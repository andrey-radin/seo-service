import { lemma, lemmatizePhrase, tokenize } from "@seo/shared";
import { isStopword } from "./stopwords";

/**
 * F-T2-12 «ТЗ на SEO-копирайтинг» (§17.7): TOP-10 → корпус лемм → tf-idf →
 * термины, объём, структура H2, подсветки.
 *
 * Формулы зафиксированы здесь и покрыты тестами:
 *
 *   tf(t, d)   = count(t, d) / |terms(d)|
 *   idf(t)     = ln(1 + N / df(t))
 *   tfidf(t)   = (Σ_d tf(t, d)) × idf(t)          — средний tf по корпусу × idf
 *   coverage(t)= df(t) / N
 *
 * Термин попадает в ТЗ, если `coverage ≥ 0.4` (у ≥40% страниц TOP, §17.7) и он
 * недоиспользован у нас. «Недоиспользован» — наша доля термина ниже медианной
 * доли по TOP; если нашей страницы нет, поле остаётся `null`, а не «да».
 *
 * Всё считается детерминированно: порядок — coverage ↓, tfidf ↓, термин ↑.
 */

export const COPYWRITING_VERSION = "1.0.0";

export const COPYWRITING_DEFAULTS = {
  /** Термин есть у ≥40% TOP (§17.7). */
  minTermCoverage: 0.4,
  /** Кластер H2 есть у ≥30% TOP (§17.7). */
  minHeadingCoverage: 0.3,
  /** Объём: медиана TOP ±20% (§17.7). */
  volumeTolerance: 0.2,
  /** Минимальная длина леммы термина. */
  minTermLength: 3,
  /** Сколько терминов отдавать в ТЗ. */
  maxTerms: 60,
  /** Сколько кластеров H2 отдавать в ТЗ. */
  maxHeadings: 20,
} as const;

export interface CopywritingDocument {
  url: string;
  /** Текст страницы (body), уже без тегов. */
  text: string;
  /** Заголовки H2 как есть — из них строятся кластеры структуры. */
  h2: readonly string[];
  wordCount: number;
}

export interface CopywritingTerm {
  /** Лемма — ключ термина. */
  lemma: string;
  /** Самая частая поверхностная форма среди TOP. */
  surface: string;
  documentFrequency: number;
  /** Доля страниц TOP, где встречается термин. */
  coverage: number;
  occurrences: number;
  /** Средний tf по документам корпуса. */
  tf: number;
  idf: number;
  tfidf: number;
  /** Вхождения у нас; null — наша страница не передана. */
  ourOccurrences: number | null;
  /** Наша доля термина (вхождений на 1000 слов); null — страницы нет. */
  ourShare: number | null;
  /** Медианная доля термина по TOP (на 1000 слов). */
  topShare: number;
  /** true только когда наша доля строго ниже медианной; null — сравнивать не с чем. */
  underused: boolean | null;
}

export interface CopywritingHeadingCluster {
  /** Ключ кластера — отсортированные леммы заголовка. */
  lemmaKey: string;
  /** Самый частый вариант заголовка среди TOP. */
  heading: string;
  /** Доля страниц TOP, где есть заголовок этого кластера. */
  coverage: number;
  documents: number;
  /** Примеры заголовков кластера (по одному на страницу, до 3). */
  examples: string[];
}

export interface CopywritingVolume {
  /** Медиана слов по прочитанным страницам TOP. */
  median: number;
  /** Рекомендуемый минимум: медиана × (1 − 0.2). */
  min: number;
  /** Рекомендуемый максимум: медиана × (1 + 0.2). */
  max: number;
  documents: number;
  tolerance: number;
}

export interface CopywritingTermsResult {
  terms: CopywritingTerm[];
  /** Сколько терминов отброшено порогом покрытия. */
  filteredByCoverage: number;
  /** Сколько терминов отброшено как служебные/короткие. */
  filteredByLength: number;
  documents: number;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return round2((left + right) / 2);
}

/** Леммы текста без стоп-слов: служебные слова не термины ТЗ. */
export function contentLemmas(text: string, minLength: number = COPYWRITING_DEFAULTS.minTermLength): string[] {
  const result: string[] = [];
  for (const token of tokenize(text)) {
    if (token.length < minLength) continue;
    // Числа и диапазоны вида «1996-2026» — не термины, даже если длинные.
    if (!/[a-zа-я]/u.test(token)) continue;
    if (isStopword(token, token)) continue;
    const stem = lemma(token);
    if (stem.length < minLength) continue;
    if (isStopword(token, stem)) continue;
    result.push(stem);
  }
  return result;
}

interface TermAccumulator {
  lemma: string;
  documentFrequency: number;
  occurrences: number;
  tfSum: number;
  surfaces: Map<string, number>;
  /** Доля термина в каждом документе, на 1000 слов. */
  shares: number[];
}

function surfaceForm(text: string, target: string): string {
  for (const token of tokenize(text)) {
    if (token.length < 2) continue;
    if (lemma(token) === target) return token;
  }
  return target;
}

/**
 * Термины корпуса TOP: tf-idf по леммам и фильтр `coverage ≥ minCoverage`.
 * `ourText` опционален: без него `underused = null` (сравнивать не с чем).
 */
export function buildCopywritingTerms(
  documents: readonly CopywritingDocument[],
  options: {
    minCoverage?: number;
    maxTerms?: number;
    minTermLength?: number;
    ourText?: string | null;
    ourWordCount?: number | null;
  } = {},
): CopywritingTermsResult {
  const minCoverage = options.minCoverage ?? COPYWRITING_DEFAULTS.minTermCoverage;
  const maxTerms = options.maxTerms ?? COPYWRITING_DEFAULTS.maxTerms;
  const minTermLength = options.minTermLength ?? COPYWRITING_DEFAULTS.minTermLength;
  const total = documents.length;

  const accumulators = new Map<string, TermAccumulator>();
  let filteredByLength = 0;
  const seenShort = new Set<string>();

  for (const document of documents) {
    const lemmas = contentLemmas(document.text, minTermLength);
    const perDocument = new Map<string, number>();
    for (const stem of lemmas) perDocument.set(stem, (perDocument.get(stem) ?? 0) + 1);
    const totalTerms = lemmas.length;

    for (const [stem, count] of perDocument) {
      const existing = accumulators.get(stem);
      const accumulator: TermAccumulator =
        existing ??
        {
          lemma: stem,
          documentFrequency: 0,
          occurrences: 0,
          tfSum: 0,
          surfaces: new Map(),
          shares: [],
        };
      accumulator.documentFrequency += 1;
      accumulator.occurrences += count;
      accumulator.tfSum += totalTerms > 0 ? count / totalTerms : 0;
      const surface = surfaceForm(document.text, stem);
      accumulator.surfaces.set(surface, (accumulator.surfaces.get(surface) ?? 0) + 1);
      if (document.wordCount > 0) {
        accumulator.shares.push((count / document.wordCount) * 1_000);
      }
      if (!existing) accumulators.set(stem, accumulator);
    }

    // Короткие токены не попадают в `perDocument`, но их полезно посчитать
    // для честной статистики «сколько отброшено фильтром длины».
    for (const token of tokenize(document.text)) {
      if (token.length < minTermLength && !isStopword(token, token) && !seenShort.has(token)) {
        seenShort.add(token);
        filteredByLength += 1;
      }
    }
  }

  const ourLemmas =
    options.ourText === null || options.ourText === undefined
      ? null
      : contentLemmas(options.ourText, minTermLength);
  const ourCounts = new Map<string, number>();
  for (const stem of ourLemmas ?? []) ourCounts.set(stem, (ourCounts.get(stem) ?? 0) + 1);
  const ourWordCount =
    options.ourWordCount ??
    (options.ourText ? options.ourText.split(/\s+/u).filter(Boolean).length : 0);

  const terms: CopywritingTerm[] = [];
  let filteredByCoverage = 0;

  for (const accumulator of accumulators.values()) {
    const coverage = total > 0 ? accumulator.documentFrequency / total : 0;
    if (coverage < minCoverage) {
      filteredByCoverage += 1;
      continue;
    }
    const idf = total > 0 ? Math.log(1 + total / Math.max(1, accumulator.documentFrequency)) : 0;
    const tf = accumulator.tfSum / Math.max(1, total);
    const topShare = median(accumulator.shares) ?? 0;
    const ourOccurrences = ourCounts.get(accumulator.lemma) ?? null;
    const ourShare =
      ourOccurrences === null || ourWordCount <= 0
        ? ourOccurrences === null
          ? null
          : 0
        : round2((ourOccurrences / ourWordCount) * 1_000);

    terms.push({
      lemma: accumulator.lemma,
      surface: bestSurface(accumulator.surfaces),
      documentFrequency: accumulator.documentFrequency,
      coverage: round4(coverage),
      occurrences: accumulator.occurrences,
      tf: round4(tf),
      idf: round4(idf),
      tfidf: round4(tf * idf),
      ourOccurrences,
      ourShare,
      topShare,
      underused: ourShare === null ? null : ourShare < topShare,
    });
  }

  terms.sort(
    (left, right) =>
      right.coverage - left.coverage ||
      right.tfidf - left.tfidf ||
      left.lemma.localeCompare(right.lemma, "ru"),
  );

  return {
    terms: terms.slice(0, maxTerms),
    filteredByCoverage,
    filteredByLength,
    documents: total,
  };
}

function bestSurface(surfaces: Map<string, number>): string {
  let best = "";
  let bestCount = -1;
  for (const [surface, count] of surfaces) {
    if (count > bestCount || (count === bestCount && surface.localeCompare(best, "ru") < 0)) {
      best = surface;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Кластеры H2 по леммам: заголовки с одинаковым набором лемм — один кластер.
 * В ТЗ попадают кластеры, встречающиеся у ≥30% TOP (§17.7).
 */
export function clusterHeadings(
  documents: readonly { url: string; h2: readonly string[] }[],
  options: { minCoverage?: number; maxHeadings?: number } = {},
): CopywritingHeadingCluster[] {
  const minCoverage = options.minCoverage ?? COPYWRITING_DEFAULTS.minHeadingCoverage;
  const maxHeadings = options.maxHeadings ?? COPYWRITING_DEFAULTS.maxHeadings;
  const total = documents.length;

  const clusters = new Map<
    string,
    { pages: Set<string>; counts: Map<string, number>; examples: string[] }
  >();

  for (const document of documents) {
    for (const heading of document.h2) {
      const parsed = lemmatizePhrase(heading, { dropStopwords: true, minLength: 2 });
      const key = parsed.mask;
      if (!key) continue;
      const existing = clusters.get(key);
      const cluster =
        existing ?? { pages: new Set<string>(), counts: new Map<string, number>(), examples: [] };
      cluster.pages.add(document.url);
      const text = heading.trim();
      cluster.counts.set(text, (cluster.counts.get(text) ?? 0) + 1);
      if (!cluster.examples.includes(text) && cluster.examples.length < 3) {
        cluster.examples.push(text);
      }
      if (!existing) clusters.set(key, cluster);
    }
  }

  const result: CopywritingHeadingCluster[] = [];
  for (const [lemmaKey, cluster] of clusters) {
    const coverage = total > 0 ? cluster.pages.size / total : 0;
    if (coverage < minCoverage) continue;
    result.push({
      lemmaKey,
      heading: bestSurface(cluster.counts),
      coverage: round4(coverage),
      documents: cluster.pages.size,
      examples: cluster.examples,
    });
  }

  result.sort(
    (left, right) =>
      right.coverage - left.coverage ||
      right.documents - left.documents ||
      left.heading.localeCompare(right.heading, "ru"),
  );
  return result.slice(0, maxHeadings);
}

/** Рекомендованный объём: медиана TOP ±20% (§17.7). */
export function recommendedVolume(
  wordCounts: readonly number[],
  tolerance = COPYWRITING_DEFAULTS.volumeTolerance,
): CopywritingVolume | null {
  const med = median(wordCounts.filter((value) => value > 0));
  if (med === null || med <= 0) return null;
  return {
    median: Math.round(med),
    min: Math.round(med * (1 - tolerance)),
    max: Math.round(med * (1 + tolerance)),
    documents: wordCounts.filter((value) => value > 0).length,
    tolerance,
  };
}

export interface CopywritingHighlight {
  text: string;
  occurrences: number;
  /** Сколько документов TOP дали эту подсветку. */
  documents: number;
}

/**
 * Подсветки из сниппетов выдачи (§17.7). Дубликаты склеиваются без учёта
 * регистра и ё/е; порядок — по числу страниц, затем по числу вхождений.
 */
export function collectHighlights(
  snippets: readonly { url: string; highlights: readonly string[] }[],
  limit = 30,
): CopywritingHighlight[] {
  const byKey = new Map<string, { text: string; occurrences: number; pages: Set<string> }>();
  for (const snippet of snippets) {
    for (const raw of snippet.highlights) {
      const text = raw.trim();
      if (text.length === 0) continue;
      const key = text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
      const existing = byKey.get(key);
      const entry = existing ?? { text, occurrences: 0, pages: new Set<string>() };
      entry.occurrences += 1;
      entry.pages.add(snippet.url);
      if (!existing) byKey.set(key, entry);
    }
  }
  return [...byKey.values()]
    .map((entry) => ({ text: entry.text, occurrences: entry.occurrences, documents: entry.pages.size }))
    .sort(
      (left, right) =>
        right.documents - left.documents ||
        right.occurrences - left.occurrences ||
        left.text.localeCompare(right.text, "ru"),
    )
    .slice(0, limit);
}
