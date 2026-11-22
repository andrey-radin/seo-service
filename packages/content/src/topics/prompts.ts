import { sha256Hex } from "@seo/shared";
import { UNTRUSTED_DATA_RULES, buildUntrustedBlock, type LlmMessage } from "@seo/llm";
import type { TopicsInput } from "./input";

/**
 * PH-01, волна 2: версионированная рубрика тем для статей (навык `seo-topics`).
 *
 * Требования к уникальности и составу темы зафиксированы здесь, а не в свободной
 * инструкции пользователя. Версия промпта входит в ключ кэша (§9.12), поэтому
 * правка текста обязана поднимать `TOPICS_PROMPT_VERSION`.
 *
 * Донор выбирает ВЧ/СЧ/НЧ-запросы по частотности Wordstat. У нас частотность —
 * внешние данные (§9.4): читается только из глобального кэша; если он пуст,
 * модель честно распределяет ключи по семядру и помечает «частоты не собраны»,
 * а не выдумывает числа (§28.8).
 */

export const TOPICS_PROMPT_VERSION = "topics.v1";

export const TOPICS_TASK_KIND = "topics_generate";

export interface TopicsWordstatHint {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface TopicsPromptContext {
  /** Частотность из глобального кэша Wordstat; пусто — данных нет. */
  wordstat: readonly TopicsWordstatHint[];
}

function wordstatBlock(context: TopicsPromptContext): string {
  if (context.wordstat.length === 0) return "данных нет";
  return [...context.wordstat]
    .sort((left, right) => right.shows - left.shows || left.phrase.localeCompare(right.phrase))
    .slice(0, 100)
    .map((row) => `${row.phrase} — ${row.shows} (${row.freqType})`)
    .join("\n");
}

function untrustedInputs(payload: TopicsInput, context: TopicsPromptContext): string {
  return buildUntrustedBlock([
    {
      label: "Семантическое ядро",
      text: payload.semanticCore.length > 0 ? payload.semanticCore.join("; ") : "не передано",
    },
    {
      label: "Частотность Wordstat (ориентир, не выдумывай числа)",
      text: wordstatBlock(context),
    },
    {
      label: "Запрещённые пересечения (уже существуют) и раскрытие у конкурентов",
      text: [
        payload.excludedTopics.length > 0 ? `excludedTopics: ${payload.excludedTopics.join("; ")}` : "excludedTopics: нет",
        payload.competitorTopics.length > 0
          ? `competitorTopics: ${payload.competitorTopics.join("; ")}`
          : "competitorTopics: не переданы",
      ].join("\n"),
    },
  ]).block;
}

const TOPICS_RULES = [
  "Ты контент-стратег. Генерируешь темы для статей по нише и семантическому ядру.",
  "Правила:",
  "- Опирайся только на вход: бренд, нишу, регион, семантическое ядро, частотность.",
  "- Ровно count тем; каждая тема связана с нишей сайта и чётко разбивается на H2.",
  "- Ключи темы — только из семантического ядра; новые запросы не выдумывай.",
  "- Распределяй ключи равномерно, без перекоса в одну группу. Если частотность есть — бери ВЧ/СЧ/НЧ по частотности: ВЧ 10 000–30 000 (2–3), СЧ 1 000–10 000 (2–4), НЧ 100–1 000 (2–4), итог 6–11 запросов; сверхширокие (>30 000) не бери. Если частот нет — распредели по ядру равномерно и пометь это.",
  "- Тема не должна пересекаться с excludedTopics и раскрытием у конкурентов (по смыслу и по ключам, а не только дословно).",
  "- Для каждой темы укажи intent (informational/commercial/transactional) и whyUnique.",
  "- Не выдумывай спрос и цифры: если частотность не передана, не называй чисел.",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"topics": [{"title": string, "intent": "informational" | "commercial" | "transactional", ' +
    '"h2": [string], "keywords": [string], "whyUnique": string, "notes": [string]}], "notes": [string]}',
].join("\n");

export function buildTopicsMessages(
  payload: TopicsInput,
  context: TopicsPromptContext,
): LlmMessage[] {
  const input = {
    brand: payload.brand,
    topic: payload.topic,
    region: payload.region,
    count: payload.count,
  };
  return [
    { role: "system", content: `${TOPICS_RULES}\n${UNTRUSTED_DATA_RULES}` },
    {
      role: "user",
      content: [
        "Вход:",
        JSON.stringify(input, null, 2),
        untrustedInputs(payload, context),
        "Верни JSON: topics[{title, intent, h2, keywords, whyUnique, notes}], notes[].",
      ].join("\n\n"),
    },
  ];
}

/** Хэш входа для `llm_cache`; частотность входит в хэш, потому что меняет результат (§9.12). */
export function topicsInputHash(payload: TopicsInput, context: TopicsPromptContext): string {
  const normalize = (values: readonly string[]): string[] =>
    [...new Set(values.map((value) => value.trim().toLowerCase()))].sort();
  const canonical = {
    brand: payload.brand.trim(),
    topic: payload.topic.trim(),
    region: payload.region,
    count: payload.count,
    useWordstat: payload.useWordstat,
    semanticCore: normalize(payload.semanticCore),
    excludedTopics: normalize(payload.excludedTopics),
    competitorTopics: normalize(payload.competitorTopics),
    wordstat: [...context.wordstat]
      .map((row) => `${row.phrase.trim().toLowerCase()}|${row.shows}|${row.freqType}`)
      .sort(),
  };
  return sha256Hex(JSON.stringify(canonical));
}
