import {
  analyzeText,
  evaluateTextFlags,
  type LemmaFrequency,
  type TextFlags,
  type TextMetrics,
  type TextThresholds,
} from "@seo/core";
import { lemmatizePhrase } from "@seo/shared";

/**
 * F-T1-09 «Релевантность зон и переоптимизация»: как запрос распределён по зонам
 * документа (Title, Description, H1, H2, текст) и есть ли признаки переоптимизации.
 *
 * Считается детерминированно по фактам страницы: леммы запроса, покрытие зоны,
 * вхождения и плотность. Пороги — из `scoring_config.thresholds`; ничего не
 * «доопределяется» из SERP: медианы конкурентов (F-T2) здесь не имитируются.
 */

export const ZONE_RELEVANCE_LIMITS = {
  /** Плотность лемм запроса в тексте (%), выше которой это признак переоптимизации. */
  densityMax: 5,
  /** Сколько вхождений в Title/H1 уже считается повтором. */
  repeatWarn: 1,
} as const;

export const ZONES = ["title", "description", "h1", "h2", "body"] as const;
export type ZoneName = (typeof ZONES)[number];

export type ZoneTexts = Record<ZoneName, string>;

export interface ZoneQueryStats {
  /** Леммы запроса после отбрасывания стоп-слов. */
  lemmas: string[];
  /** Полное вхождение фразы (без учёта регистра/ё) — по каждой зоне. */
  phraseMatch: Record<ZoneName, boolean>;
  /** Покрытие запроса по зоне [0..1]: доля лемм запроса, найденных в зоне. */
  coverage: Record<ZoneName, number>;
  /** Абсолютные вхождения лемм запроса по зоне. */
  occurrences: Record<ZoneName, number>;
  /** Вхождения на 100 лемм зоны. */
  densityPct: Record<ZoneName, number>;
  /** Зона с максимальным покрытием (при равенстве — с большим числом вхождений). */
  topZone: ZoneName | null;
  /** Леммы запроса, повторённые в Title/H1 чаще `repeatWarn`. */
  titleRepeats: string[];
  h1Repeats: string[];
  /** Плотность в тексте выше порога. */
  densityHigh: boolean;
}

export interface ZoneRelevanceReport {
  checkedAt: string;
  mode: "zone_relevance";
  source: {
    url: string;
    finalUrl: string;
    status: number;
    contentType: string | null;
  };
  zones: Record<ZoneName, { chars: number; lemmas: number }>;
  queries: ZoneQueryStats[];
  page: {
    metrics: TextMetrics;
    flags: TextFlags;
    /** Самые частые леммы текста — для чтения вместе с зонами. */
    topLemmas: LemmaFrequency[];
  };
  thresholds: TextThresholds & { zoneDensityMax: number };
  notes: string[];
}

export interface ZoneRelevanceInput {
  source: ZoneRelevanceReport["source"];
  zones: ZoneTexts;
  queries: readonly string[];
  thresholds: TextThresholds;
  zoneDensityMax?: number;
  useSerpMedian: boolean;
}

function normalizePhrase(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

function lemmaCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const lemma of lemmatizePhrase(text, { minLength: 2 }).lemmas) {
    counts.set(lemma, (counts.get(lemma) ?? 0) + 1);
  }
  return counts;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function analyzeZoneRelevance(input: ZoneRelevanceInput): ZoneRelevanceReport {
  const zoneDensityMax = input.zoneDensityMax ?? ZONE_RELEVANCE_LIMITS.densityMax;
  const notes: string[] = [];

  const counts = {} as Record<ZoneName, Map<string, number>>;
  const zoneInfo = {} as Record<ZoneName, { chars: number; lemmas: number }>;
  for (const zone of ZONES) {
    const text = input.zones[zone];
    const map = lemmaCounts(text);
    counts[zone] = map;
    let lemmas = 0;
    for (const value of map.values()) lemmas += value;
    zoneInfo[zone] = { chars: text.length, lemmas };
  }

  const queries: ZoneQueryStats[] = [];
  for (const rawQuery of input.queries) {
    const parsed = lemmatizePhrase(rawQuery, { dropStopwords: true });
    const lemmas = [...new Set(parsed.lemmas)];
    if (lemmas.length === 0) {
      notes.push(`запрос «${rawQuery}» состоит только из стоп-слов — пропущен`);
      continue;
    }

    const phrase = normalizePhrase(rawQuery);
    const coverage = {} as Record<ZoneName, number>;
    const occurrences = {} as Record<ZoneName, number>;
    const densityPct = {} as Record<ZoneName, number>;
    const phraseMatch = {} as Record<ZoneName, boolean>;

    for (const zone of ZONES) {
      let matched = 0;
      let total = 0;
      for (const lemma of lemmas) {
        const count = counts[zone].get(lemma) ?? 0;
        if (count > 0) matched += 1;
        total += count;
      }
      coverage[zone] = round2(matched / lemmas.length);
      occurrences[zone] = total;
      densityPct[zone] = zoneInfo[zone].lemmas > 0 ? round2((total / zoneInfo[zone].lemmas) * 100) : 0;
      phraseMatch[zone] = phrase.length > 0 && normalizePhrase(input.zones[zone]).includes(phrase);
    }

    let topZone: ZoneName | null = null;
    for (const zone of ZONES) {
      if (topZone === null) {
        topZone = zone;
        continue;
      }
      const better =
        coverage[zone] > coverage[topZone] ||
        (coverage[zone] === coverage[topZone] && occurrences[zone] > occurrences[topZone]);
      if (better) topZone = zone;
    }
    if (topZone !== null && coverage[topZone] === 0) topZone = null;

    const repeats = (zone: ZoneName): string[] =>
      lemmas
        .map((lemma) => ({ lemma, count: counts[zone].get(lemma) ?? 0 }))
        .filter((entry) => entry.count > ZONE_RELEVANCE_LIMITS.repeatWarn)
        .map((entry) => entry.lemma);

    queries.push({
      lemmas,
      phraseMatch,
      coverage,
      occurrences,
      densityPct,
      topZone,
      titleRepeats: repeats("title"),
      h1Repeats: repeats("h1"),
      densityHigh: densityPct.body > zoneDensityMax,
    });
  }

  const metrics = analyzeText(input.zones.body);
  const flags = evaluateTextFlags(metrics, input.thresholds);

  if (input.useSerpMedian) {
    notes.push(
      "useSerpMedian игнорируется: SERP-медианы конкурентов (F-T2) не собираются, " +
        "пороги берутся из scoring_config.thresholds",
    );
  }
  if (input.zones.body.length === 0) {
    notes.push("текст страницы пуст (или не HTML) — зоны Title/Description актуальны, тело нет");
  }
  notes.push("зона body — весь текст страницы, включая заголовки: разделение по DOM не выполняется");

  return {
    checkedAt: new Date().toISOString(),
    mode: "zone_relevance",
    source: input.source,
    zones: zoneInfo,
    queries,
    page: { metrics, flags, topLemmas: metrics.topLemmas.slice(0, 10) },
    thresholds: { ...input.thresholds, zoneDensityMax },
    notes,
  };
}
