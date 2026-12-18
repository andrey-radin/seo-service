import { lemma, normalizeWord, RU_STOPWORDS, tokenize } from "@seo/shared";

/**
 * F-T2-09 «Анализ спроса (интент)» (§17.2–17.3).
 *
 * Все формулы живут здесь и покрыты тестами; обработчик только собирает данные
 * (SERP-кэш + Wordstat) и пишет результат.
 *
 *   интент            — правило-эвристика по маркерам фразы (без LLM);
 *   коммерциализация  — 0..100: доля коммерческих сниппетов TOP + реклама;
 *   конкурентность    — overlap TOP-10 двух регионов (0..100), §17.2;
 *   геозависимость    — 1 − overlap (выдача меняется от региона);
 *   локализация       — local/regional/federal по overlap (§17.2);
 *   тематический словарь — леммы заголовков/сниппетов TOP без стоп-слов.
 *
 * Сезонность не считается: динамики Wordstat по месяцам в системе нет, и
 * «оценка на глаз» здесь была бы выдумкой.
 */

export const QUERY_ANALYSIS_VERSION = "1.0.0";

export type QueryIntent =
  | "informational"
  | "commercial"
  | "transactional"
  | "navigational"
  | "unknown";

export type QueryLocalization = "local" | "regional" | "federal";

export type CompetitionLevel = "low" | "medium" | "high";

const INTENT_MARKERS: ReadonlyArray<{
  intent: Exclude<QueryIntent, "unknown">;
  words: readonly string[];
}> = [
  {
    intent: "transactional",
    words: [
      "купить", "куплю", "заказать", "заказ", "цена", "цены", "стоимость", "стоит",
      "прайс", "прайс-лист", "оплата", "доставка", "аренда", "прокат", "скидка",
      "акция", "распродажа", "buy", "order", "price", "pricing", "cost", "costs",
      "cheap", "discount", "sale", "hire",
    ],
  },
  {
    intent: "commercial",
    words: [
      "лучший", "лучшие", "рейтинг", "обзор", "сравнение", "сравнить", "отзывы",
      "отзыв", "какой выбрать", "какие лучше", "топ", "характеристики", "услуги",
      "best", "review", "compare", "top", "vs", "services", "agency",
    ],
  },
  {
    intent: "informational",
    words: [
      "что такое", "как", "почему", "зачем", "инструкция", "руководство", "пример",
      "виды", "определение", "своими руками", "фото", "скачать", "how", "what",
      "why", "guide", "tutorial", "example", "wiki",
    ],
  },
  {
    intent: "navigational",
    words: [
      "официальный сайт", "личный кабинет", "вход", "войти", "контакты", "адрес",
      "телефон", "сайт", "official site", "login", "contact",
    ],
  },
];

/** Порядок разрешения ничьей: более конкретный интент выигрывает. */
const INTENT_PRECEDENCE: readonly QueryIntent[] = [
  "transactional",
  "commercial",
  "navigational",
  "informational",
];

function markerMatches(tokens: readonly string[], phrase: string, marker: string): boolean {
  if (marker.includes(" ") || marker.includes("-")) {
    return phrase.includes(marker);
  }
  const normalized = normalizeWord(marker);
  return tokens.includes(normalized);
}

/** Интент по маркерам фразы; ничьи разрешаются фиксированным порядком. */
export function classifyIntent(phrase: string): QueryIntent {
  const normalized = normalizeWord(phrase);
  const tokens = tokenize(phrase);
  const scores = new Map<QueryIntent, number>();
  for (const group of INTENT_MARKERS) {
    let hits = 0;
    for (const marker of group.words) {
      if (markerMatches(tokens, normalized, marker)) hits += 1;
    }
    if (hits > 0) scores.set(group.intent, hits);
  }
  if (scores.size === 0) return "unknown";

  let best: QueryIntent = "unknown";
  let bestScore = 0;
  for (const intent of INTENT_PRECEDENCE) {
    const score = scores.get(intent) ?? 0;
    if (score > bestScore) {
      best = intent;
      bestScore = score;
    }
  }
  return best;
}

const COMMERCIAL_TEXT_MARKERS: readonly string[] = [
  "купить", "заказать", "цена", "цены", "стоимость", "прайс", "скидка", "акция",
  "доставка", "оплата", "услуги", "под ключ", "недорого", "распродажа", "buy",
  "price", "order", "sale", "discount", "shop",
];

/** Есть ли в тексте сниппета коммерческий сигнал. */
export function hasCommercialSignal(text: string): boolean {
  const normalized = normalizeWord(text);
  return COMMERCIAL_TEXT_MARKERS.some((marker) => normalized.includes(marker));
}

export interface CommercialityInput {
  /** Заголовок + сниппет результатов TOP-10. */
  top: readonly { title?: string | null; snippet?: string | null }[];
  /** Число рекламных блоков; `null` — данные о рекламе отсутствуют. */
  ads: number | null;
}

export interface CommercialityResult {
  /** 0..100; null — нет ни выдачи, ни данных о рекламе. */
  score: number | null;
  /** Доля сниппетов TOP с коммерческим сигналом [0..1]. */
  commercialShare: number | null;
  /** Вклад рекламы [0..1]. */
  adsFactor: number | null;
}

/**
 * §17.3: доля коммерческих сигналов TOP + реклама.
 * `0.6 * commercialShare + 0.4 * adsFactor`; отсутствующий компонент не
 * подменяется нулём — вес перераспределяется на имеющийся.
 */
export function commerciality(input: CommercialityInput): CommercialityResult {
  const texts = input.top
    .map((entry) => [entry.title ?? "", entry.snippet ?? ""].join(" ").trim())
    .filter((text) => text.length > 0);
  const commercialShare =
    texts.length === 0
      ? null
      : texts.filter((text) => hasCommercialSignal(text)).length / texts.length;
  const adsFactor =
    input.ads === null || input.ads < 0 ? null : Math.min(1, input.ads / 3);

  let score: number | null = null;
  if (commercialShare !== null && adsFactor !== null) {
    score = Math.round(100 * (0.6 * commercialShare + 0.4 * adsFactor));
  } else if (commercialShare !== null) {
    score = Math.round(100 * commercialShare);
  } else if (adsFactor !== null) {
    score = Math.round(100 * adsFactor);
  }
  return { score, commercialShare, adsFactor };
}

export interface GeoAnalysis {
  /** |TOP_a ∩ TOP_b| / 10, как в §17.2. */
  overlap: number;
  /** 0..100: конкурентность по §17.2. */
  competition: number;
  level: CompetitionLevel;
  /** 1 − overlap: выдача меняется от региона. */
  geoDependence: number;
  localization: QueryLocalization;
}

/**
 * §17.2: overlap TOP-10 двух регионов. <0.3 — низкая, 0.3..0.7 — средняя,
 * >0.7 — высокая; та же шкала даёт уровень локализации.
 *
 * Делитель — 10 (TOP-10 по ТЗ). Если провайдер вернул меньше 10 результатов,
 * берётся фактическая длина: иначе три одинаковых URL в короткой выдаче дали бы
 * «0.3 = средняя конкурентность» вместо «1.0 = та же выдача».
 */
export function analyzeGeo(topA: readonly string[], topB: readonly string[]): GeoAnalysis {
  const setA = new Set(topA);
  const intersection = topB.filter((url) => setA.has(url)).length;
  const denominator = Math.min(10, Math.max(topA.length, topB.length));
  const overlap = denominator === 0 ? 0 : Math.min(1, intersection / denominator);
  const level: CompetitionLevel = overlap < 0.3 ? "low" : overlap > 0.7 ? "high" : "medium";
  const localization: QueryLocalization =
    overlap > 0.7 ? "federal" : overlap < 0.3 ? "local" : "regional";
  return {
    overlap: round(overlap, 3),
    competition: Math.round(overlap * 100),
    level,
    geoDependence: round(1 - overlap, 3),
    localization,
  };
}

export interface ThemeWord {
  lemma: string;
  count: number;
}

/**
 * Тематический словарь: леммы заголовков/сниппетов TOP без стоп-слов.
 * Порядок детерминирован: частота по убыванию, затем алфавит.
 */
export function themeWords(
  entries: readonly { title?: string | null; snippet?: string | null }[],
  options: { limit?: number; minCount?: number } = {},
): ThemeWord[] {
  const limit = options.limit ?? 20;
  const minCount = options.minCount ?? 2;
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const text = [entry.title ?? "", entry.snippet ?? ""].join(" ");
    const seen = new Set<string>();
    for (const token of tokenize(text)) {
      if (token.length < 3) continue;
      if (RU_STOPWORDS.has(token)) continue;
      const stem = lemma(token);
      if (stem.length < 3 || RU_STOPWORDS.has(stem) || seen.has(stem)) continue;
      seen.add(stem);
      counts.set(stem, (counts.get(stem) ?? 0) + 1);
    }
  }
  return [...counts]
    .filter(([, count]) => count >= minCount)
    .map(([stem, count]) => ({ lemma: stem, count }))
    .sort((a, b) => b.count - a.count || a.lemma.localeCompare(b.lemma, "ru"))
    .slice(0, limit);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
