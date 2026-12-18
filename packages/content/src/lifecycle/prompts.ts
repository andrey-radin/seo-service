import { UNTRUSTED_DATA_RULES, buildUntrustedBlock, type LlmMessage } from "@seo/llm";
import type { ContentArticle, ContentBrief, ContentPlanInput } from "./contracts";

export const CONTENT_LIFECYCLE_PROMPT_VERSION = "content-lifecycle.v1";

const JSON_SHAPE = '{"title":string,"slug":string,"metaTitle":string,"metaDescription":string,"intro":string,"sections":[{"heading":string,"level":2,"paragraphs":[string],"bullets":[string]}],"faq":[{"question":string,"answer":string}],"keyPhrases":[string],"cta":string|null,"notes":[string],"citations":[{"claim":string,"sourceIds":[string]}]}';

function inputBlock(plan: ContentPlanInput, brief: ContentBrief, article?: ContentArticle): string {
  return buildUntrustedBlock([
    { label: "План", text: JSON.stringify(plan) },
    { label: "SEO brief", text: JSON.stringify(brief) },
    ...(article ? [{ label: "Текущая статья", text: JSON.stringify(article) }] : []),
  ]).block;
}

export function buildLifecycleArticleMessages(plan: ContentPlanInput, brief: ContentBrief): LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        "Ты SEO-редактор. Пиши статью по плану и доказательному brief.",
        "- Не добавляй факты, цифры, кейсы, отзывы, исследования и ссылки, которых нет в источниках.",
        "- Используй excerpt источника только в указанном смысле; не расширяй утверждение.",
        "- Для каждого проверяемого утверждения (числа, цена, процент, сравнение, гарантия) добавь citations: claim — точное предложение статьи, sourceIds — id источников.",
        "- Если доказательства нет, сформулируй рекомендацию без неподтверждённого факта и отметь notes.",
        "- Следуй H2-кластерам и объёму brief; естественно покрой semanticCore.",
        "- slug обязан точно совпасть с планом. Не добавляй Markdown-обёртку вокруг JSON.",
        `Форма JSON: ${JSON_SHAPE}`,
        UNTRUSTED_DATA_RULES,
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Бренд: ${plan.brand}. Тема: ${plan.topic}. Регион: ${plan.region}. Язык: ${plan.language}.`,
        inputBlock(plan, brief),
        "Верни один JSON-объект статьи.",
      ].join("\n\n"),
    },
  ];
}

export function buildContentEditMessages(plan: ContentPlanInput, article: ContentArticle): LlmMessage[] {
  const brief: ContentBrief = {
    topic: plan.topic,
    region: plan.region,
    engine: plan.engine,
    device: plan.device,
    semanticCore: plan.semanticCore,
    sources: plan.sources,
    sourceRefs: plan.sources.map((source) => source.id),
    serp: [],
    notes: ["editor pass: сохранить доказательства и структуру"],
  };
  return [
    {
      role: "system",
      content: [
        "Ты отдельный редактор фактчека. Улучши ясность и структуру, но не меняй смысл фактов.",
        "- Сохрани все citations и sourceIds. Не добавляй новые источники или неподтверждённые утверждения.",
        "- Удали placeholder, воду, повторы и необработанные TODO; не выдумывай замену.",
        "- Сохрани slug, metaTitle, metaDescription, смысл FAQ и CTA.",
        "- Не добавляй Markdown вокруг JSON.",
        `Форма JSON: ${JSON_SHAPE}`,
        UNTRUSTED_DATA_RULES,
      ].join("\n"),
    },
    {
      role: "user",
      content: [inputBlock(plan, brief, article), "Верни отредактированный JSON."].join("\n\n"),
    },
  ];
}
