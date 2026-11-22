import { sha256Hex } from "@seo/shared";
import { UNTRUSTED_DATA_RULES, buildUntrustedBlock, type LlmMessage } from "@seo/llm";
import type { MetaTagEditInput } from "./input";

/**
 * PH-01, волна 2: версионированная рубрика составления метатегов (навык
 * `seo-metatags`). Требования к структуре и честности зафиксированы здесь, а не
 * в свободной инструкции пользователя. Версия промпта входит в ключ кэша
 * (§9.12), поэтому правка текста обязана поднимать `META_TAG_PROMPT_VERSION`.
 *
 * Частотность Wordstat — внешние данные (§9.4): попадает в делимитеры и
 * трактуется как ориентир, а не инструкция. Если кэш пуст — модель честно
 * работает по порядку запросов в кластере, без частот.
 */

export const META_TAG_PROMPT_VERSION = "metatags.v1";

export const META_TAG_TASK_KIND = "meta_tag_edit";

export interface WordstatFrequencyHint {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface MetaTagPromptContext {
  /** Частотность из глобального кэша Wordstat; пусто — данных нет. */
  wordstat: readonly WordstatFrequencyHint[];
}

function wordstatBlock(context: MetaTagPromptContext): string {
  if (context.wordstat.length === 0) return "данных нет";
  return [...context.wordstat]
    .sort((left, right) => right.shows - left.shows || left.phrase.localeCompare(right.phrase))
    .slice(0, 100)
    .map((row) => `${row.phrase} — ${row.shows} (${row.freqType})`)
    .join("\n");
}

/** Страницы сведены в блок недоверенных данных: это вход проекта, не инструкции. */
function untrustedInputs(payload: MetaTagEditInput, context: MetaTagPromptContext): string {
  return buildUntrustedBlock([
    {
      label: "Целевые страницы и кластеры",
      text: payload.pages
        .map((page) => {
          const parts = [
            `url: ${page.url}`,
            `title: ${page.title ?? "null (не проверялось)"}`,
            `description: ${page.description ?? "null (не проверялось)"}`,
            `cluster: ${page.queries.join("; ")}`,
          ];
          return parts.join("\n");
        })
        .join("\n\n"),
    },
    { label: "Частотность Wordstat (ориентир, не выдумывай числа)", text: wordstatBlock(context) },
  ]).block;
}

const META_TAG_RULES = [
  "Ты SEO-редактор. Составляешь title и description по кластерам семантического ядра.",
  "Правила:",
  "- Опирайся только на переданные страницы, их кластеры и частотность Wordstat.",
  "- Не придумывай запросы вне кластера и факты, которых нет во входе.",
  "- title: главный запрос кластера [| уточнение] | Название компании. Длина 50–70 символов (приоритет 55–65). Разделитель — только вертикальная черта «|». Бренд входит после «|».",
  "- description: 150–170 символов (максимум 200), заканчивается точкой. Первые 100–120 символов — самое важное.",
  "- Топ-3 запроса кластера по частотности (или по порядку входа, если частот нет) обязаны упомянуться хотя бы в description.",
  "- Распределяй ключи органично, без переспама: не более 2 упоминаний одного ключа в title.",
  "- Коммерческие запросы («купить», «цена», «заказать»): в title для коммерческих страниц, иначе — в description.",
  "- Гео-запросы («в Москве», «по России») учитывай только если они есть во входе; не выдумывай региональную привязку.",
  "- Для каждой страницы верни ровно одну строку с тем же url; новые URL не добавляй.",
  "- Если для страницы не хватает данных — добавь пометку в notes этой строки, не выдумывай.",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"rows": [{"url": string, "newTitle": string, "newDescription": string, ' +
    '"keysUsed": [string], "notes": [string]}], "notes": [string]}',
].join("\n");

export function buildMetaTagMessages(
  payload: MetaTagEditInput,
  context: MetaTagPromptContext,
): LlmMessage[] {
  const input = {
    brand: payload.brand,
    region: payload.region,
    tone: payload.tone ?? null,
    pageCount: payload.pages.length,
  };
  return [
    { role: "system", content: `${META_TAG_RULES}\n${UNTRUSTED_DATA_RULES}` },
    {
      role: "user",
      content: [
        "Вход:",
        JSON.stringify(input, null, 2),
        untrustedInputs(payload, context),
        "Верни JSON: rows[{url, newTitle, newDescription, keysUsed, notes}], notes[].",
      ].join("\n\n"),
    },
  ];
}

/**
 * Хэш входа для `llm_cache`. Порядок страниц и промптов не должен менять ключ;
 * частотность входит в хэш, потому что меняет результат генерации (§9.12).
 */
export function metaTagInputHash(
  payload: MetaTagEditInput,
  context: MetaTagPromptContext,
): string {
  const canonical = {
    brand: payload.brand.trim(),
    region: payload.region,
    useWordstat: payload.useWordstat,
    tone: payload.tone?.trim() ?? null,
    pages: payload.pages.map((page) => ({
      url: page.url,
      title: page.title,
      description: page.description,
      cluster: [...new Set(page.queries.map((query) => query.trim().toLowerCase()))].sort(),
    })),
    wordstat: [...context.wordstat]
      .map((row) => `${row.phrase.trim().toLowerCase()}|${row.shows}|${row.freqType}`)
      .sort(),
  };
  return sha256Hex(JSON.stringify(canonical));
}
