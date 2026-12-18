import { registrableDomain } from "@seo/shared";
import type { AiCheckRow } from "@seo/db";

/**
 * Восприятие бренда в ответах ИИ: что именно ассистенты говорят о нас.
 *
 * Детерминированно: из сохранённых ответов (`answer_text`) берутся предложения
 * с упоминанием бренда/домена, их тон оценивается маркерами, одинаковые тезисы
 * агрегируются. Это эвристика, а не LLM-анализ: заметки отчёта прямо об этом
 * говорят, а пустые данные дают «н/д», не выдуманные утверждения.
 */

export const BRAND_PERCEPTION_LIMITS = {
  defaultPeriodDays: 30,
  defaultLimit: 50,
  maxChecks: 5_000,
} as const;

const NEGATIVE = /(дорог|плох|хуже|не работает|проблем|жалоб|минус|недостат|обман|штраф|бан\b|санкц|утеч|сбой|ошибк|медленн|неудобн|разочаров)/iu;
const POSITIVE = /(лучш|над[её]жн|удобн|быстр|качествен|рекомендую|выгодн|понятн|отличн|хорош)/iu;

export type BrandTone = "positive" | "negative" | "neutral" | "mixed";

export interface BrandPerceptionClaim {
  claim: string;
  tone: BrandTone;
  count: number;
  engines: string[];
  examples: string[];
  prompts: string[];
}

export interface BrandPerceptionReport {
  checkedAt: string;
  projectId: string;
  periodDays: number;
  brand: string | null;
  domain: string | null;
  checks: {
    total: number;
    withText: number;
    mentioning: number;
  };
  sentiment: {
    positive: number;
    negative: number;
    neutral: number;
    mixed: number;
    unknown: number;
  };
  storedScoreAvg: number | null;
  aspects: Array<{ aspect: string; mentions: number; score: number | null }>;
  claims: BrandPerceptionClaim[];
  notes: string[];
}

export interface BrandPerceptionOptions {
  periodDays: number;
  brand?: string | null;
  domain?: string | null;
  minMentions?: number;
  limit?: number;
  now?: () => Date;
}

/** Предложения ответа без пустых и слишком коротких фрагментов. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?…])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 10);
}

/** Что считать упоминанием бренда: имя бренда, домен и его корневое слово. */
export function brandTokens(brand?: string | null, domain?: string | null): string[] {
  const tokens = new Set<string>();
  const add = (value: string | null | undefined): void => {
    const clean = value?.trim().toLowerCase();
    if (clean && clean.length >= 3) tokens.add(clean);
  };
  add(brand);
  add(domain);
  if (domain) {
    const registrable = registrableDomain(domain.trim().toLowerCase());
    add(registrable);
    const label = (registrable ?? domain.trim().toLowerCase()).split(".")[0];
    add(label);
  }
  return [...tokens];
}

export function mentionsBrand(sentence: string, tokens: readonly string[]): boolean {
  const text = sentence.toLowerCase();
  return tokens.some((token) => text.includes(token));
}

export function toneOf(sentence: string): BrandTone {
  const negative = NEGATIVE.test(sentence);
  const positive = POSITIVE.test(sentence);
  if (negative && positive) return "mixed";
  if (negative) return "negative";
  if (positive) return "positive";
  return "neutral";
}

/** Ключ тезиса: без регистра, ё→е, пунктуации и лишних пробелов. */
export function claimKey(sentence: string): string {
  return sentence
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[«»"“”„'`]/g, "")
    .replace(/[^\p{L}\p{N}%+\-.,:/ ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function aspectScore(sentiment: string | undefined): number | null {
  switch (sentiment) {
    case "positive":
      return 1;
    case "negative":
      return -1;
    case "neutral":
    case "mixed":
      return 0;
    default:
      return null;
  }
}

export function buildBrandPerception(
  projectId: string,
  checks: readonly AiCheckRow[],
  options: BrandPerceptionOptions,
): BrandPerceptionReport {
  const now = options.now?.() ?? new Date();
  const brand = options.brand?.trim() || null;
  const domain = options.domain?.trim() || null;
  const tokens = brandTokens(brand, domain);
  const minMentions = Math.max(1, options.minMentions ?? 1);
  const limit = options.limit ?? BRAND_PERCEPTION_LIMITS.defaultLimit;

  const sentiment = { positive: 0, negative: 0, neutral: 0, mixed: 0, unknown: 0 };
  const aspects = new Map<string, { mentions: number; scoreSum: number; scored: number }>();
  let scoreSum = 0;
  let scoreCount = 0;
  let withText = 0;
  let mentioning = 0;

  interface ClaimEntry {
    original: string;
    tones: Map<BrandTone, number>;
    engines: Set<string>;
    examples: Set<string>;
    prompts: Set<string>;
    count: number;
  }
  const claims = new Map<string, ClaimEntry>();

  for (const check of checks) {
    const tone = check.sentiment;
    if (tone === "positive" || tone === "negative" || tone === "neutral" || tone === "mixed") {
      sentiment[tone] += 1;
    } else {
      sentiment.unknown += 1;
    }
    if (typeof check.sentimentScore === "number" && Number.isFinite(check.sentimentScore)) {
      scoreSum += check.sentimentScore;
      scoreCount += 1;
    }
    for (const [aspect, value] of Object.entries(check.sentimentAspects ?? {})) {
      const entry = aspects.get(aspect) ?? { mentions: 0, scoreSum: 0, scored: 0 };
      entry.mentions += 1;
      const score = aspectScore(value?.sentiment);
      if (score !== null) {
        entry.scoreSum += score;
        entry.scored += 1;
      }
      aspects.set(aspect, entry);
    }

    const text = check.answerText?.trim();
    if (!text) continue;
    withText += 1;
    let checkMentioned = false;
    for (const sentence of splitSentences(text)) {
      if (!mentionsBrand(sentence, tokens)) continue;
      checkMentioned = true;
      const key = claimKey(sentence);
      if (!key) continue;
      const entry = claims.get(key) ?? {
        original: sentence,
        tones: new Map<BrandTone, number>(),
        engines: new Set<string>(),
        examples: new Set<string>(),
        prompts: new Set<string>(),
        count: 0,
      };
      const sentenceTone = toneOf(sentence);
      entry.tones.set(sentenceTone, (entry.tones.get(sentenceTone) ?? 0) + 1);
      entry.engines.add(check.engine);
      entry.count += 1;
      if (entry.examples.size < 3) entry.examples.add(sentence);
      if (check.promptText) entry.prompts.add(check.promptText);
      claims.set(key, entry);
    }
    if (checkMentioned) mentioning += 1;
  }

  const TONE_ORDER: BrandTone[] = ["negative", "mixed", "neutral", "positive"];
  const claimRows: BrandPerceptionClaim[] = [...claims.entries()]
    .map(([key, entry]) => {
      const tone = [...entry.tones.entries()].sort(
        (left, right) =>
          right[1] - left[1] || TONE_ORDER.indexOf(left[0]) - TONE_ORDER.indexOf(right[0]),
      )[0]?.[0] ?? "neutral";
      return {
        claim: key,
        tone,
        count: entry.count,
        engines: [...entry.engines].sort(),
        examples: [...entry.examples],
        prompts: [...entry.prompts].slice(0, 3),
      };
    })
    .filter((row) => row.count >= minMentions)
    .sort(
      (left, right) =>
        (right.tone === "negative" ? 1 : 0) - (left.tone === "negative" ? 1 : 0)
        || right.count - left.count
        || left.claim.localeCompare(right.claim),
    )
    .slice(0, limit);

  const notes: string[] = [
    "тон и тезисы определены эвристикой по маркерам в сохранённых ответах, без LLM",
    "учитываются только успешные проверки (status=ok) за период",
  ];
  if (checks.length === 0) notes.push("успешных нейро-проверок за период нет");
  else if (withText === 0) notes.push("ответы не сохранены (answer_text пуст) — тезисы не извлечь");
  if (tokens.length === 0) notes.push("бренд и домен неизвестны — упоминания не распознаются");
  else if (checks.length > 0 && withText > 0 && mentioning === 0) {
    notes.push(`упоминаний «${tokens[0]}» в ответах нет`);
  }

  return {
    checkedAt: now.toISOString(),
    projectId,
    periodDays: options.periodDays,
    brand,
    domain,
    checks: { total: checks.length, withText, mentioning },
    sentiment,
    storedScoreAvg: scoreCount === 0 ? null : Math.round((scoreSum / scoreCount) * 100) / 100,
    aspects: [...aspects.entries()]
      .map(([aspect, entry]) => ({
        aspect,
        mentions: entry.mentions,
        score: entry.scored === 0 ? null : Math.round((entry.scoreSum / entry.scored) * 100) / 100,
      }))
      .sort((left, right) => right.mentions - left.mentions || left.aspect.localeCompare(right.aspect)),
    claims: claimRows,
    notes,
  };
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function buildBrandPerceptionCsv(report: BrandPerceptionReport): string {
  const header = ["claim", "tone", "count", "engines", "example", "prompts"];
  const rows = report.claims.map((claim) => [
    claim.claim,
    claim.tone,
    String(claim.count),
    claim.engines.join("|"),
    claim.examples[0] ?? "",
    claim.prompts.join(" | "),
  ]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}
