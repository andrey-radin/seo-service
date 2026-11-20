import { RU_STOPWORDS } from "@seo/shared";

/**
 * Служебные слова для текстовых корпусов: русские — из `@seo/shared`, английские —
 * здесь. ТОП-10 и страницы конкурентов часто англоязычные, и «the»/«for» в списке
 * LSI-терминов — шум, а не термин.
 */

/** Английские служебные слова: title/H1/текст бывают на английском. */
export const EN_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "is",
  "it", "more", "new", "of", "on", "or", "our", "that", "the", "this", "to", "was",
  "we", "what", "why", "with", "you", "your", "all", "about", "into", "over", "out",
  "not", "no", "can", "will", "has", "have", "had", "do", "does", "did", "but", "if",
  "so", "than", "then", "there", "these", "those", "they", "their", "its", "also",
  "may", "should", "would", "could", "when", "which", "who",
]);

/** Проверка по исходной форме и по лемме: «of» и «the» не проходят ни там, ни там. */
export function isStopword(token: string, stem: string): boolean {
  return (
    RU_STOPWORDS.has(token) ||
    RU_STOPWORDS.has(stem) ||
    EN_STOPWORDS.has(token) ||
    EN_STOPWORDS.has(stem)
  );
}
