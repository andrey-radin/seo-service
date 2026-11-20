import { lemma, normalizeWord, RU_STOPWORDS, tokenize } from "@seo/shared";

/**
 * F-T2-10 «Семантика конкурента» (§17.8): n-граммы из title/H1/анкоров →
 * кандидаты фраз.
 *
 * Правила детерминированы и не зависят от порядка страниц:
 *  - n-граммы строятся по леммам, поэтому «пластиковые окна» и «пластиковых окон»
 *    дают один кандидат (ключ — последовательность лемм);
 *  - кандидат отбрасывается, если встречается меньше чем на `minPages` страницах
 *    (одна страница — это её собственный заголовок, а не тема сайта);
 *  - поверхностная форма (то, что попадёт в отчёт и набор фраз) — самый частый
 *    вариант написания, при равенстве — алфавитный порядок;
 *  - минус-слова фильтруют кандидата по леммам, а не по подстроке.
 *
 * Частоты Wordstat сюда не входят: это отдельный (необязательный) шаг, и без
 * источника он не подменяется нулём.
 */

export const NGRAM_VERSION = "1.0.0";

export interface NgramDocument {
  url: string;
  title?: string | null;
  h1?: readonly string[];
  /** Тексты ссылок со страницы (анкоры исходящих ссылок). */
  anchors?: readonly string[];
}

export type NgramSource = "title" | "h1" | "anchor";

export interface NgramOptions {
  /** Размеры n-грамм; по умолчанию 2 и 3. */
  sizes?: readonly number[];
  /** Минимум страниц, где встречается n-грамма. */
  minPages?: number;
  /** Минус-слова: кандидат отбрасывается, если содержит любую лемму. */
  minusWords?: readonly string[];
  /** Верхняя граница числа кандидатов. */
  limit?: number;
  /** Включать униграммы (1-словные кандидаты). */
  includeUnigrams?: boolean;
}

export interface NgramCandidate {
  /** Поверхностная форма — самый частый вариант написания. */
  phrase: string;
  /** Ключ по леммам; им же дедуплицируются кандидаты. */
  lemmaKey: string;
  size: number;
  /** Число страниц, где n-грамма встречается. */
  pageCount: number;
  /** Всего вхождений по всем источникам. */
  occurrences: number;
  /** Разбивка по источникам: сколько страниц дали n-грамму. */
  sources: Record<NgramSource, number>;
  /** Ранжирование: число страниц, затем вхождения. */
  score: number;
}

interface Accumulator {
  lemmaKey: string;
  size: number;
  phraseCounts: Map<string, number>;
  pages: Set<string>;
  occurrences: number;
  sources: Record<NgramSource, Set<string>>;
}

function sourceTexts(document: NgramDocument): Array<{ source: NgramSource; text: string }> {
  const result: Array<{ source: NgramSource; text: string }> = [];
  if (document.title) result.push({ source: "title", text: document.title });
  for (const heading of document.h1 ?? []) {
    if (heading) result.push({ source: "h1", text: heading });
  }
  for (const anchor of document.anchors ?? []) {
    if (anchor) result.push({ source: "anchor", text: anchor });
  }
  return result;
}

/** Английские служебные слова: tittle/H1 конкурента часто на английском. */
const EN_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "is",
  "it", "more", "new", "of", "on", "or", "our", "that", "the", "this", "to", "was",
  "we", "what", "why", "with", "you", "your", "all", "about", "into", "over", "out",
]);

function isStopword(token: string, stem: string): boolean {
  return (
    RU_STOPWORDS.has(token) ||
    RU_STOPWORDS.has(stem) ||
    EN_STOPWORDS.has(token) ||
    EN_STOPWORDS.has(stem)
  );
}

/**
 * Служебные слова не выбрасываются из текста, а помечаются: n-грамма не может
 * начинаться или заканчиваться служебным словом, но внутри фразы оно остаётся
 * («окна под ключ», «code of conduct» — живые запросы; «под ключ» и «of conduct»
 * обрезанными кандидатами не становятся).
 */
interface NgramToken {
  lemma: string;
  surface: string;
  stop: boolean;
}

function tokensOf(text: string): NgramToken[] {
  const result: NgramToken[] = [];
  for (const token of tokenize(text)) {
    if (token.length < 2) continue;
    const stem = lemma(token);
    if (stem.length < 2) continue;
    result.push({
      lemma: stem,
      surface: normalizeWord(token),
      stop: isStopword(token, stem),
    });
  }
  return result;
}

function allNumeric(lemmas: readonly string[]): boolean {
  return lemmas.length > 0 && lemmas.every((value) => /^\d+$/.test(value));
}

function minusLemmas(words: readonly string[]): Set<string> {
  const result = new Set<string>();
  for (const word of words) {
    for (const token of tokensOf(word)) result.add(token.lemma);
  }
  return result;
}

/**
 * Кандидаты из набора страниц: n-граммы по леммам, фильтр по числу страниц и
 * минус-словам, ранжирование «страницы → вхождения → алфавит».
 */
export function extractNgramCandidates(
  documents: readonly NgramDocument[],
  options: NgramOptions = {},
): NgramCandidate[] {
  const sizes = options.includeUnigrams ? [1, ...(options.sizes ?? [2, 3])] : (options.sizes ?? [2, 3]);
  const minPages = Math.max(1, options.minPages ?? 2);
  const minus = minusLemmas(options.minusWords ?? []);
  const accumulators = new Map<string, Accumulator>();

  for (const document of documents) {
    // Одна страница может дать n-грамму несколько раз (title + H1 + анкор);
    // `pageCount` считает страницы, `occurrences` — вхождения.
    for (const { source, text } of sourceTexts(document)) {
      const tokens = tokensOf(text);
      for (const size of sizes) {
        if (size < 1 || size > tokens.length) continue;
        for (let start = 0; start + size <= tokens.length; start += 1) {
          const slice = tokens.slice(start, start + size);
          const first = slice[0];
          const last = slice[slice.length - 1];
          if (!first || !last) continue;
          // Служебное слово на краю — обрывок, а не фраза.
          if (first.stop || last.stop) continue;
          const lemmaKey = slice.map((token) => token.lemma).join(" ");
          const phrase = slice.map((token) => token.surface).join(" ");
          const existing = accumulators.get(lemmaKey);
          const accumulator: Accumulator =
            existing ??
            {
              lemmaKey,
              size,
              phraseCounts: new Map(),
              pages: new Set(),
              occurrences: 0,
              sources: { title: new Set(), h1: new Set(), anchor: new Set() },
            };
          accumulator.phraseCounts.set(phrase, (accumulator.phraseCounts.get(phrase) ?? 0) + 1);
          accumulator.occurrences += 1;
          accumulator.pages.add(document.url);
          accumulator.sources[source].add(document.url);
          if (!existing) accumulators.set(lemmaKey, accumulator);
        }
      }
    }
  }

  const candidates: NgramCandidate[] = [];
  for (const accumulator of accumulators.values()) {
    if (accumulator.pages.size < minPages) continue;
    const lemmas = accumulator.lemmaKey.split(" ");
    // «2026» или «10 19» — не фраза для ядра.
    if (allNumeric(lemmas)) continue;
    if (minus.size > 0 && lemmas.some((value) => minus.has(value))) continue;
    candidates.push({
      phrase: bestPhrase(accumulator.phraseCounts),
      lemmaKey: accumulator.lemmaKey,
      size: accumulator.size,
      pageCount: accumulator.pages.size,
      occurrences: accumulator.occurrences,
      sources: {
        title: accumulator.sources.title.size,
        h1: accumulator.sources.h1.size,
        anchor: accumulator.sources.anchor.size,
      },
      score: accumulator.pages.size,
    });
  }

  candidates.sort(
    (a, b) =>
      b.pageCount - a.pageCount ||
      b.occurrences - a.occurrences ||
      a.phrase.localeCompare(b.phrase, "ru"),
  );
  return options.limit === undefined ? candidates : candidates.slice(0, options.limit);
}

function bestPhrase(counts: Map<string, number>): string {
  let best = "";
  let bestCount = -1;
  for (const [phrase, count] of counts) {
    if (count > bestCount || (count === bestCount && phrase.localeCompare(best, "ru") < 0)) {
      best = phrase;
      bestCount = count;
    }
  }
  return best;
}

/** Анкоры: тексты ссылок, найденных на странице, без само-ссылок. */
export function anchorsOf(
  links: readonly { href: string; text: string }[],
  pageUrl: string,
): string[] {
  const result: string[] = [];
  for (const link of links) {
    const text = link.text.trim();
    if (text.length === 0) continue;
    if (link.href === pageUrl) continue;
    result.push(text);
  }
  return result;
}
