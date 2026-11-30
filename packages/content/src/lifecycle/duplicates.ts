export interface DuplicateCandidate {
  id: string;
  url: string;
  title: string;
  mainText: string;
  noindex?: boolean;
  canonical?: string | null;
  redirected?: boolean;
}

export interface NearDuplicateMatch {
  candidateId: string;
  url: string;
  titleSimilarity: number;
  containment: number;
  jaccard: number;
  reasons: string[];
}

const WORD_RE = /[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu;

export function normalizeContentText(text: string): string[] {
  return (text.toLocaleLowerCase().replace(/ё/gu, "е").match(WORD_RE) ?? []).filter(
    (word) => word.length > 1,
  );
}

export function ngramSet(words: readonly string[], size = 5): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index <= words.length - size; index += 1) {
    result.add(words.slice(index, index + size).join(" "));
  }
  return result;
}

export function mainContainment(sourceText: string, candidateText: string, size = 5): number {
  const source = ngramSet(normalizeContentText(sourceText), size);
  const candidate = ngramSet(normalizeContentText(candidateText), size);
  if (source.size === 0) return 0;
  let overlap = 0;
  for (const gram of source) if (candidate.has(gram)) overlap += 1;
  return overlap / source.size;
}

export function shingleJaccard(leftText: string, rightText: string, size = 3): number {
  const left = ngramSet(normalizeContentText(leftText), size);
  const right = ngramSet(normalizeContentText(rightText), size);
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const gram of left) if (right.has(gram)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

export function titleSimilarity(left: string, right: string): number {
  return shingleJaccard(left, right, 1);
}

export function articlePlainText(article: {
  title: string;
  intro: string;
  sections: ReadonlyArray<{ heading: string; paragraphs: readonly string[]; bullets: readonly string[] }>;
  faq?: ReadonlyArray<{ question: string; answer: string }>;
}): string {
  return [
    article.title,
    article.intro,
    ...article.sections.flatMap((section) => [
      section.heading,
      ...section.paragraphs,
      ...section.bullets,
    ]),
    ...(article.faq?.length ? ["FAQ"] : []),
    ...(article.faq ?? []).flatMap((item) => [item.question, item.answer]),
  ].join("\n");
}

/** Пороги совпадают с проверяемым правилом донора; canonical/noindex не сравниваем как скрытые страницы. */
export function auditNearDuplicate(
  source: DuplicateCandidate,
  candidates: readonly DuplicateCandidate[],
): NearDuplicateMatch[] {
  return candidates
    .filter((candidate) => candidate.id !== source.id)
    .filter((candidate) => !candidate.noindex && !candidate.redirected)
    .map((candidate) => {
      const titleScore = titleSimilarity(source.title, candidate.title);
      const containment = mainContainment(source.mainText, candidate.mainText);
      const jaccard = shingleJaccard(source.mainText, candidate.mainText);
      const reasons: string[] = [];
      if (containment >= 0.45) reasons.push("main_5gram_containment>=0.45");
      if (titleScore >= 0.8) reasons.push("title_jaccard>=0.8");
      if (jaccard >= 0.85) reasons.push("body_jaccard>=0.85");
      return {
        candidateId: candidate.id,
        url: candidate.url,
        titleSimilarity: titleScore,
        containment,
        jaccard,
        reasons,
      };
    })
    .filter((match) => match.reasons.length > 0)
    .sort((left, right) => right.containment - left.containment || right.titleSimilarity - left.titleSimilarity);
}
