/**
 * Подсветка бренда и конкурентов в тексте ответа ИИ: разбиение на сегменты
 * без исполнения разметки (текст источника никогда не рендерится как HTML).
 */

export type HighlightTone = "brand" | "competitor";

export interface HighlightTerm {
  text: string;
  tone: HighlightTone;
}

export interface HighlightSegment {
  text: string;
  tone: HighlightTone | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitHighlights(
  source: string,
  terms: readonly HighlightTerm[],
): HighlightSegment[] {
  const usable = terms
    .map((term) => ({ ...term, text: term.text.trim() }))
    .filter((term) => term.text.length >= 2);
  if (!source || usable.length === 0) return source ? [{ text: source, tone: null }] : [];

  // Длинные термины первыми: «Гео-Строй» побеждает «Гео».
  const sorted = [...usable].sort((left, right) => right.text.length - left.text.length);
  const pattern = new RegExp(`(${sorted.map((term) => escapeRegExp(term.text)).join("|")})`, "giu");
  const byLower = new Map<string, HighlightTone>();
  for (const term of sorted) {
    const key = term.text.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, term.tone);
  }

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) segments.push({ text: source.slice(lastIndex, index), tone: null });
    const text = match[0];
    segments.push({ text, tone: byLower.get(text.toLowerCase()) ?? null });
    lastIndex = index + text.length;
  }
  if (lastIndex < source.length) segments.push({ text: source.slice(lastIndex), tone: null });
  return segments;
}
