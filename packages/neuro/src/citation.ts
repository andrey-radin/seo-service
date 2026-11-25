import type { CitationQuality, NeuroSource } from "./types";

/**
 * Патч v3.8.1 §2: качество цитирования.
 *
 * Эвристический уровень (бесплатно, детерминирован):
 * - `primary_source` — наш URL первый (или единственный) источник ответа;
 * - `listed_among_others` — URL в списке из 3+ источников;
 * - `passing_mention` — упомянут в тексте без ссылки, или ссылка не в списке;
 * - `negative` — только LLM-уровень (эвристика не отличает);
 * - `unknown` — нет ни текста, ни источников.
 *
 * LLM-уровень (по квоте) подключается в handler'е: если эвристика вернула
 * `passing_mention`/`unknown` и есть фрагмент текста — промпт «1=основной
 * источник, 2=в списке, 3=вскользь, 4=негатив» мапится в enum.
 */

export function heuristicCitationQuality(input: {
  siteDomain: string;
  sources: readonly NeuroSource[];
  answerText: string | null;
}): CitationQuality {
  const { siteDomain, sources, answerText } = input;

  const ours = sources.filter((source) => {
    const sourceDomain = source.domain?.toLowerCase() ?? "";
    const site = siteDomain.toLowerCase();
    return sourceDomain === site || source.url.toLowerCase().includes(site);
  });
  if (ours.length > 0) {
    const firstOursPosition = Math.min(...ours.map((source) => source.position));
    // Первый (или единственный) источник в ответе с несколькими ссылками
    // и развёрнутым текстом — основной источник.
    if (firstOursPosition === 1 && (sources.length <= 2 || (answerText?.length ?? 0) > 400)) {
      return "primary_source";
    }
    if (sources.length >= 3) {
      return "listed_among_others";
    }
    return "primary_source";
  }

  // Ссылки нет: упоминание домена/бренда в тексте «вскользь».
  if (answerText && siteDomain && answerText.toLowerCase().includes(siteDomain.toLowerCase())) {
    return "passing_mention";
  }
  return "unknown";
}

/** Маппинг ответа LLM (1..4) в enum для второго уровня оценки. */
export function citationQualityFromLlmScore(score: unknown): CitationQuality {
  const value = typeof score === "string" ? Number(score) : score;
  switch (value) {
    case 1:
      return "primary_source";
    case 2:
      return "listed_among_others";
    case 3:
      return "passing_mention";
    case 4:
      return "negative";
    default:
      return "unknown";
  }
}

/** Считает по каждой вариации: «бренд упомянут в N из M вариаций». */
export function intentMentionRate(
  rows: readonly { status: string; brandMentioned: boolean }[],
): number | null {
  if (rows.length === 0) return null;
  const ok = rows.filter((row) => row.status === "ok");
  if (ok.length === 0) return null;
  const rate = ok.filter((row) => row.brandMentioned).length / ok.length;
  return Math.round(rate * 10_000) / 10_000;
}
