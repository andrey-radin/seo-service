import type { LlmMessage } from "@seo/llm";
import type { RetrievalHit } from "./types";

/**
 * F-T3-04: промпт agent-чата.
 *
 * Ответ строится только по переданным фрагментам: у модели нет доступа к БД,
 * а «додумать» цифру она не имеет права. Ссылки в ответе — `ref` из выдачи,
 * которые обработчик потом сверяет с реальными источниками.
 *
 * Версия промпта входит в отчёт: по ней видно, каким шаблоном получен ответ.
 */

export const CHAT_PROMPT_VERSION = "project_chat.v1";

const CHAT_RULES = [
  "Ты аналитик SEO-проекта. Отвечаешь на вопрос по данным проекта.",
  "Правила:",
  "- Опирайся ТОЛЬКО на фрагменты ниже. Своих знаний о сайте не используй.",
  "- Каждое фактическое утверждение подкрепляй ссылкой на ref фрагмента.",
  "- Не выдумывай цифры, даты, URL, названия инструментов и выводы.",
  "- Если фрагменты не содержат ответа, поставь insufficientData=true и коротко объясни, чего не хватает.",
  "- Не предлагай действий, меняющих данные: чат read-only.",
  "- Пиши по-русски, кратко и по делу; без вступлений вида «как ИИ».",
  "Верни один JSON-объект ровно такой формы (без markdown, без комментариев):",
  '{"answer": string, "citations": [{"ref": string, "note": string}], ' +
    '"insufficientData": boolean, "followUps": [string]}',
].join("\n");

function fragmentBlock(hits: readonly RetrievalHit[]): string {
  return hits
    .map((hit, index) => {
      const head = `[${index + 1}] ref=${hit.ref} kind=${hit.kind} title=${hit.title}`;
      return `${head}\n${hit.text}`;
    })
    .join("\n\n");
}

export function buildChatMessages(
  question: string,
  hits: readonly RetrievalHit[],
): LlmMessage[] {
  const body =
    hits.length === 0
      ? "Фрагментов нет: по данным проекта ничего не найдено."
      : fragmentBlock(hits);
  return [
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
  ];
}
