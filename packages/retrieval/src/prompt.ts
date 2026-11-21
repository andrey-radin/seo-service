import { UNTRUSTED_DATA_RULES, buildUntrustedBlock, type UntrustedBlock } from "@seo/llm";
import type { LlmMessage } from "@seo/llm";
import type { RetrievalHit } from "./types";

/**
 * F-T3-04: промпт agent-чата.
 *
 * Ответ строится только по переданным фрагментам: у модели нет доступа к БД,
 * а «додумать» цифру она не имеет права. Ссылки в ответе — `ref` из выдачи,
 * которые обработчик потом сверяет с реальными источниками.
 *
 * Фрагменты — **недоверенные данные** (§9.4): заголовки страниц и текст пришли
 * с чужого сайта, поэтому они лежат внутри делимитеров, а правила прямо
 * запрещают исполнять из них инструкции. Найденные маркеры инъекции не
 * вырезаются, а записываются в отчёт (`injectionSignals`): это факт о данных.
 *
 * Версия промпта входит в отчёт: по ней видно, каким шаблоном получен ответ.
 */

export const CHAT_PROMPT_VERSION = "project_chat.v2";

const CHAT_RULES = [
  "Ты аналитик SEO-проекта. Отвечаешь на вопрос по данным проекта.",
  "Правила:",
  "- Опирайся ТОЛЬКО на фрагменты ниже. Своих знаний о сайте не используй.",
  "- Каждое фактическое утверждение подкрепляй ссылкой на ref фрагмента.",
  "- Не выдумывай цифры, даты, URL, названия инструментов и выводы.",
  "- Если фрагменты не содержат ответа, поставь insufficientData=true и коротко объясни, чего не хватает.",
  "- Не предлагай действий, меняющих данные: чат read-only.",
  UNTRUSTED_DATA_RULES,
  "- Пиши по-русски, кратко и по делу; без вступлений вида «как ИИ».",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"answer": string, "citations": [{"ref": string, "note": string}], ' +
    '"insufficientData": boolean, "followUps": [string]}',
].join("\n");

export interface ChatPrompt {
  messages: LlmMessage[];
  untrusted: UntrustedBlock;
}

export function buildChatPrompt(
  question: string,
  hits: readonly RetrievalHit[],
): ChatPrompt {
  const untrusted =
    hits.length === 0
      ? buildUntrustedBlock([])
      : buildUntrustedBlock(
          hits.map((hit) => ({
            label: `ref=${hit.ref} kind=${hit.kind} title=${hit.title}`,
            text: hit.text,
          })),
        );

  const body =
    hits.length === 0
      ? "Фрагментов нет: по данным проекта ничего не найдено."
      : untrusted.block;

  return {
    messages: [
      { role: "system", content: CHAT_RULES },
      {
        role: "user",
        content: [
          `Вопрос: ${question}`,
          `Фрагменты (${hits.length}):`,
          body,
          "Ответь JSON-объектом по форме выше. В citations указывай только ref из фрагментов.",
        ].join("\n\n"),
      },
    ],
    untrusted,
  };
}

/** Сообщения без метаданных блока — для простых вызовов и тестов. */
export function buildChatMessages(
  question: string,
  hits: readonly RetrievalHit[],
): LlmMessage[] {
  return buildChatPrompt(question, hits).messages;
}
