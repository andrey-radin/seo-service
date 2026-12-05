/**
 * Спека neuro-sentiment: тональность и aspect-анализ упоминаний бренда
 * в ответах ИИ. Считается ТОЛЬКО про бренд/продукт, не про тему вопроса;
 * если бренд в ответе не упоминается — sentiment = null (не выдумываем).
 */

export const SENTIMENTS = ["positive", "negative", "neutral", "mixed"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const SENTIMENT_ASPECT_KEYS = [
  "price",
  "quality",
  "support",
  "features",
  "reputation",
] as const;
export type SentimentAspectKey = (typeof SENTIMENT_ASPECT_KEYS)[number];

export interface SentimentAspect {
  sentiment: Sentiment;
  note: string | null;
}

export type SentimentAspects = Partial<Record<SentimentAspectKey, SentimentAspect>>;

/** Тональность упоминаний бренда в одном ответе ИИ (результат LLM-оценки). */
export interface SentimentAssessment {
  sentiment: Sentiment;
  /** Непрерывный скор -1..1: -1 резко негатив, 0 нейтрально, +1 резко позитив. */
  score: number;
  aspects: SentimentAspects;
}

export function isSentiment(value: unknown): value is Sentiment {
  return typeof value === "string" && (SENTIMENTS as readonly string[]).includes(value);
}

/**
 * Маппинг сырого `aspects` из LLM-ответа: неизвестные ключи и невалидные
 * значения отбрасываются, note обрезается. Ничего не додумывается.
 */
export function normalizeSentimentAspects(raw: unknown): SentimentAspects {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const result: SentimentAspects = {};
  for (const key of SENTIMENT_ASPECT_KEYS) {
    const entry = source[key];
    if (typeof entry !== "object" || entry === null) continue;
    const sentiment = (entry as Record<string, unknown>).sentiment;
    if (!isSentiment(sentiment)) continue;
    const note = (entry as Record<string, unknown>).note;
    result[key] = {
      sentiment,
      note: typeof note === "string" && note.trim().length > 0 ? note.trim().slice(0, 300) : null,
    };
  }
  return result;
}

/** Валидация SentimentAssessment из произвольного значения (кэш, тесты). */
export function isSentimentAssessment(value: unknown): value is SentimentAssessment {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    isSentiment(record.sentiment) &&
    typeof record.score === "number" &&
    record.score >= -1 &&
    record.score <= 1
  );
}
