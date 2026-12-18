import { lemmatizePhrase } from "@seo/shared";

/**
 * Prompt research для GEO: из семантического ядра проекта строит промпты,
 * которые реально задают ассистентам («Где купить …?», «Как выбрать …?»).
 *
 * Всё детерминировано: шаблоны по интенту фразы, кластеризация по леммам,
 * вес кластера — частотность Wordstat из кэша. LLM не вызывается, а пустой
 * кэш даёт «н/д», а не ноль.
 */

export const PROMPT_RESEARCH_LIMITS = {
  maxPhrases: 500,
  maxPrompts: 2_000,
  defaultPromptsPerCluster: 5,
  maxPromptsPerCluster: 20,
} as const;

/** Минимальные формы входа: совместимы с KeywordRow и WordstatFrequencyRow. */
export interface PromptPhraseRow {
  phrase: string;
}

export interface PromptFrequencyRow {
  phrase: string;
  shows: number;
}

export type PromptIntent = "commercial" | "informational" | "comparison" | "branded" | "neutral";

const COMMERCIAL = /(купить|заказать|цена|цены|стоимост|доставк|оплат|недорог|продаж|под ключ|записаться)/iu;
const INFORMATIONAL = /(как |что |почему |где |когда |какой |какая |какие |сколько |инструкц|руководств|обзор|отзыв)/iu;
const COMPARISON = /(или |лучше|vs|против|аналог|сравнени|разниц)/iu;

/** Интент фразы по маркерам (эвристика, не LLM). */
export function classifyPromptIntent(phrase: string, brand?: string | null): PromptIntent {
  const text = phrase.trim().toLowerCase();
  if (!text) return "neutral";
  if (brand && brand.trim().length > 0 && text.includes(brand.trim().toLowerCase())) return "branded";
  if (COMPARISON.test(text)) return "comparison";
  if (COMMERCIAL.test(text)) return "commercial";
  if (INFORMATIONAL.test(text)) return "informational";
  return "neutral";
}

const LEADING_FILLERS = new Set([
  "купить",
  "заказать",
  "найти",
  "искать",
  "цена",
  "цены",
  "стоимость",
  "недорого",
  "дешево",
  "онлайн",
]);

/** Тема из фразы без ведущих/хвостовых «покупочных» слов (сама фраза, если нечего снять). */
export function topicOf(phrase: string): string {
  const tokens = phrase.trim().split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && LEADING_FILLERS.has(tokens[0]!.toLowerCase())) tokens.shift();
  while (tokens.length > 1 && LEADING_FILLERS.has(tokens[tokens.length - 1]!.toLowerCase())) tokens.pop();
  return tokens.join(" ") || phrase.trim();
}

interface PromptTemplate {
  id: string;
  intent: PromptIntent;
  build: (topic: string, brand: string | null) => string;
}

const TEMPLATES: readonly PromptTemplate[] = [
  { id: "best", intent: "commercial", build: (topic) => `Посоветуй лучшие варианты: ${topic}` },
  { id: "where_buy", intent: "commercial", build: (topic) => `Где купить ${topic}?` },
  { id: "price", intent: "commercial", build: (topic) => `${topic}: цены и что входит` },
  { id: "how_choose", intent: "informational", build: (topic) => `Как выбрать ${topic}?` },
  { id: "what_know", intent: "informational", build: (topic) => `Что важно знать про ${topic}?` },
  { id: "mistakes", intent: "informational", build: (topic) => `${topic}: частые ошибки` },
  { id: "compare", intent: "comparison", build: (topic) => `Сравни варианты: ${topic} — в чём разница?` },
  { id: "brand", intent: "branded", build: (topic, brand) => `${brand ?? "Бренд"}: ${topic} — что предлагает?` },
];

const NEUTRAL_TEMPLATES = ["how_choose", "best", "compare", "what_know"] as const;

export interface PromptResearchPrompt {
  text: string;
  basePhrase: string;
  templateId: string;
  intent: PromptIntent;
}

export interface PromptResearchCluster {
  /** Лемма-маска кластера. */
  mask: string;
  leaderPhrase: string;
  /** Частотность лидера из кэша Wordstat; null — «н/д». */
  frequency: number | null;
  phrases: number;
  prompts: PromptResearchPrompt[];
}

export interface PromptResearchReport {
  checkedAt: string;
  projectId: string;
  keywordSetId: string;
  brand: string | null;
  region: string;
  clusters: PromptResearchCluster[];
  totals: {
    phrases: number;
    clusters: number;
    prompts: number;
    withFrequency: number;
  };
  notes: string[];
}

export interface PromptResearchOptions {
  keywordSetId: string;
  brand?: string | null;
  region: string;
  promptsPerCluster?: number;
  now?: () => Date;
}

/** Максимальная частотность фразы из кэша Wordstat (по всем типам). */
export function frequencyByPhrase(rows: readonly PromptFrequencyRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const key = row.phrase.trim().toLowerCase();
    if (!key) continue;
    const current = map.get(key);
    if (current === undefined || row.shows > current) map.set(key, row.shows);
  }
  return map;
}

export function buildPromptResearch(
  projectId: string,
  phrases: readonly PromptPhraseRow[],
  frequencies: readonly PromptFrequencyRow[],
  options: PromptResearchOptions,
): PromptResearchReport {
  const now = options.now?.() ?? new Date();
  const perCluster = Math.min(
    PROMPT_RESEARCH_LIMITS.maxPromptsPerCluster,
    Math.max(1, options.promptsPerCluster ?? PROMPT_RESEARCH_LIMITS.defaultPromptsPerCluster),
  );
  const brand = options.brand?.trim() || null;
  const freq = frequencyByPhrase(frequencies);

  const groups = new Map<string, string[]>();
  for (const row of phrases) {
    const phrase = row.phrase.trim();
    if (!phrase) continue;
    const mask = lemmatizePhrase(phrase, { dropStopwords: true }).mask || phrase.toLowerCase();
    const list = groups.get(mask) ?? [];
    list.push(phrase);
    groups.set(mask, list);
  }

  let totalPrompts = 0;
  const clusters: PromptResearchCluster[] = [];
  for (const [mask, members] of groups) {
    const uniqueMembers = [...new Set(members)];
    const withFreq = uniqueMembers
      .map((phrase) => ({ phrase, frequency: freq.get(phrase.toLowerCase()) ?? null }))
      .sort(
        (left, right) =>
          (right.frequency ?? -1) - (left.frequency ?? -1)
          || left.phrase.length - right.phrase.length
          || left.phrase.localeCompare(right.phrase),
      );
    const leader = withFreq[0]!;
    const prompts: PromptResearchPrompt[] = [];
    const seen = new Set<string>();
    for (const member of uniqueMembers) {
      if (prompts.length >= perCluster || totalPrompts >= PROMPT_RESEARCH_LIMITS.maxPrompts) break;
      const intent = classifyPromptIntent(member, brand);
      const topic = topicOf(member);
      const candidates =
        intent === "neutral"
          ? TEMPLATES.filter((template) => (NEUTRAL_TEMPLATES as readonly string[]).includes(template.id))
          : TEMPLATES.filter((template) => template.intent === intent);
      for (const template of candidates) {
        if (prompts.length >= perCluster || totalPrompts >= PROMPT_RESEARCH_LIMITS.maxPrompts) break;
        const text = template.build(topic, brand);
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        prompts.push({ text, basePhrase: member, templateId: template.id, intent: template.intent });
        totalPrompts += 1;
      }
    }
    clusters.push({
      mask,
      leaderPhrase: leader.phrase,
      frequency: leader.frequency,
      phrases: uniqueMembers.length,
      prompts,
    });
  }

  clusters.sort(
    (left, right) =>
      (right.frequency ?? -1) - (left.frequency ?? -1)
      || right.phrases - left.phrases
      || left.leaderPhrase.localeCompare(right.leaderPhrase),
  );

  const notes: string[] = [
    "промпты собраны детерминированными шаблонами по интенту фразы, без LLM",
    "частотность берётся только из кэша Wordstat: пусто = «н/д», а не ноль",
    "интент определён по маркерам фразы (эвристика), кластеры — по леммам",
  ];
  if (phrases.length === 0) notes.push("набор фраз пуст — промпты не построены");
  if (freq.size === 0) notes.push("частот Wordstat в кэше нет: вес кластеров неизвестен");

  return {
    checkedAt: now.toISOString(),
    projectId,
    keywordSetId: options.keywordSetId,
    brand,
    region: options.region,
    clusters,
    totals: {
      phrases: [...groups.values()].reduce((sum, list) => sum + new Set(list).size, 0),
      clusters: clusters.length,
      prompts: totalPrompts,
      withFrequency: clusters.filter((cluster) => cluster.frequency !== null).length,
    },
    notes,
  };
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function buildPromptResearchCsv(report: PromptResearchReport): string {
  const header = ["cluster", "leader", "frequency", "intent", "template", "prompt", "base_phrase"];
  const rows = report.clusters.flatMap((cluster) =>
    cluster.prompts.map((prompt) => [
      cluster.mask,
      cluster.leaderPhrase,
      cluster.frequency === null ? "" : String(cluster.frequency),
      prompt.intent,
      prompt.templateId,
      prompt.text,
      prompt.basePhrase,
    ]),
  );
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}
