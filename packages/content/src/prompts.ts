import { sha256Hex } from "@seo/shared";
import { UNTRUSTED_DATA_RULES, buildUntrustedBlock, type LlmMessage } from "@seo/llm";
import type { ContentPayload } from "./input";

/**
 * F-T3-03: версионированные промпты контента и GEO-материалов.
 *
 * Это порт навыков `seo-articles`/`seo-topics` в детерминированные шаблоны:
 * требования к структуре, объёму и честности зафиксированы здесь, а не в
 * свободной инструкции пользователя. Версия промпта входит в ключ кэша
 * (§9.12), поэтому правка текста промпта обязана поднимать `PROMPT_VERSION`.
 */

export const PROMPT_VERSION = "content.v3";

export const CONTENT_TASK_KIND = "content_generate";

export interface WordstatHint {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface ContentPromptContext {
  /** Частотность из глобального кэша Wordstat; пусто — данных нет. */
  wordstat: readonly WordstatHint[];
}

/**
 * Семантика и частотность — внешние данные (§9.4): фразы приходят из Wordstat
 * и выдачи, а не от нас. Они лежат внутри делимитеров, и правила промпта
 * запрещают исполнять из них инструкции. Вопросы пользователя (бренд, тема,
 * регион) остаются в обычном JSON-входе: их задаёт авторизованный пользователь.
 */
function untrustedInputs(payload: ContentPayload, context: ContentPromptContext): string {
  const wordstat =
    context.wordstat.length === 0
      ? "данных нет"
      : [...context.wordstat]
          .sort((left, right) => right.shows - left.shows || left.phrase.localeCompare(right.phrase))
          .slice(0, 100)
          .map((row) => `${row.phrase} — ${row.shows} (${row.freqType})`)
          .join("\n");
  return buildUntrustedBlock([
    {
      label: "Семантическое ядро",
      text: payload.semanticCore.length > 0 ? payload.semanticCore.join("; ") : "не передано",
    },
    { label: "Частотность Wordstat (ориентир, не выдумывай числа)", text: wordstat },
  ]).block;
}

const ARTICLE_RULES = [
  "Ты SEO-редактор и методолог GEO/AEO. Пишешь статью строго по переданным входам.",
  "Правила:",
  "- Используй только бренд, тему, регион, семантическое ядро и частотность из входа.",
  "- Не придумывай факты, цифры, кейсы, отзывы, исследования и ссылки.",
  "- Если для раздела не хватает данных, сформулируй рекомендацию и добавь пометку в notes.",
  "- Объём — около указанного wordCount (±15%), без «воды» и повторов.",
  "- informational: экспертный разбор без продажи; commercial: выгоды, сценарии использования и CTA.",
  "- Структура: title (H1), intro, 3–12 разделов H2/H3, FAQ, keyPhrases, cta.",
  "- Каждый раздел обязан содержать текст: минимум один абзац в paragraphs (или bullets, если это список).",
  "- metaTitle ≤ 60 символов, metaDescription ≤ 160 символов, slug — латиница и дефисы.",
  "- Ключевые фразы вплетай в текст естественно; отдельный список — только в keyPhrases.",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"title": string, "slug": string, "metaTitle": string, "metaDescription": string, ' +
    '"intro": string, "sections": [{"heading": string, "level": 2, "paragraphs": [string], ' +
    '"bullets": [string]}], "faq": [{"question": string, "answer": string}], ' +
    '"keyPhrases": [string], "cta": string | null, "notes": [string]}',
].join("\n");

const GEO_RULES = [
  "Ты GEO/AEO-стратег. Готовишь темы, промпты для генеративных движков и цитируемый материал.",
  "Правила:",
  "- Опирайся только на входные данные: бренд, тему, регион, семантическое ядро, частотность.",
  "- Не выдумывай факты, цифры и источники.",
  "- Темы: ровно count штук, разные интенты и кластеры, без повторов.",
  "- Промпты: так, как их реально задаёт пользователь движку; покрой каждый движок из engines.",
  "- material.summary — answer-first абзац, который можно процитировать целиком.",
  "- material.keyFacts — утверждения с основанием (evidence) из входных данных.",
  "- material.citationBlock — готовый к цитированию блок с атрибуцией бренда.",
  "- material.llmsTxtSnippet — фрагмент для llms.txt (AEO).",
  "- Если данных не хватает, честно пометь это в notes.",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"topics": [{"title": string, "intent": string, "cluster": string, "queries": [string]}], ' +
    '"prompts": [{"prompt": string, "engine": string, "intent": string}], ' +
    '"material": {"title": string, "summary": string, "keyFacts": [{"claim": string, ' +
    '"evidence": string}], "qa": [{"question": string, "answer": string}], ' +
    '"citationBlock": string, "llmsTxtSnippet": string}, "notes": [string]}',
].join("\n");

export function buildArticleMessages(
  payload: ContentPayload,
  context: ContentPromptContext,
): LlmMessage[] {
  const input = {
    brand: payload.brand,
    topic: payload.topic,
    region: payload.region,
    articleType: payload.articleType,
    wordCount: payload.wordCount,
    tone: payload.tone ?? null,
    semanticCore: payload.semanticCore,
  };
  return [
    { role: "system", content: `${ARTICLE_RULES}\n${UNTRUSTED_DATA_RULES}` },
    {
      role: "user",
      content: [
        "Вход:",
        JSON.stringify(input, null, 2),
        untrustedInputs(payload, context),
        "Верни JSON: title, slug, metaTitle, metaDescription, intro, sections[], faq[], keyPhrases[], cta, notes[].",
      ].join("\n\n"),
    },
  ];
}

export function buildGeoMessages(
  payload: ContentPayload,
  context: ContentPromptContext,
): LlmMessage[] {
  const input = {
    brand: payload.brand,
    topic: payload.topic,
    region: payload.region,
    count: payload.count,
    engines: payload.engines,
    seedPrompts: payload.seedPrompts,
    semanticCore: payload.semanticCore,
  };
  return [
    { role: "system", content: `${GEO_RULES}\n${UNTRUSTED_DATA_RULES}` },
    {
      role: "user",
      content: [
        "Вход:",
        JSON.stringify(input, null, 2),
        untrustedInputs(payload, context),
        "Верни JSON: topics[], prompts[], material{...}, notes[].",
      ].join("\n\n"),
    },
  ];
}

/**
 * Хэш входа для `llm_cache`. Порядок семядра и промптов не должен менять ключ:
 * один и тот же набор — один и тот же ответ. Частотность входит в хэш, потому
 * что она меняет результат генерации.
 */
export function contentInputHash(
  payload: ContentPayload,
  context: ContentPromptContext,
): string {
  const normalize = (values: readonly string[]): string[] =>
    [...new Set(values.map((value) => value.trim().toLowerCase()))].sort();

  const canonical = {
    mode: payload.mode,
    brand: payload.brand.trim(),
    topic: payload.topic.trim(),
    region: payload.region,
    semanticCore: normalize(payload.semanticCore),
    useWordstat: payload.useWordstat,
    ...(payload.mode === "article"
      ? {
          articleType: payload.articleType,
          wordCount: payload.wordCount,
          tone: payload.tone ?? null,
        }
      : {
          count: payload.count,
          engines: normalize(payload.engines),
          seedPrompts: normalize(payload.seedPrompts),
        }),
    wordstat: [...context.wordstat]
      .map((row) => `${row.phrase.trim().toLowerCase()}|${row.shows}|${row.freqType}`)
      .sort(),
  };
  return sha256Hex(JSON.stringify(canonical));
}
