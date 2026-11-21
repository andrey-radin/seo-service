import { articleInputSchema, geoInputSchema } from "@seo/content";
import { creditsFor } from "@seo/shared";
import { defineTool } from "./types";

/**
 * T3 — LLM-контент и GEO-материалы (F-T3-03).
 *
 * Оба инструмента ставят один сервисный unit `content_generate`: вызов LLM,
 * кэш по (project, input, promptVersion, model) и `.docx`-отчёт. Wordstat не
 * собирается заново — читается из глобального кэша, поэтому кредитов за него нет.
 */

const LLM_CALL_CREDITS = creditsFor("llm.call", 1);

export const seoArticle = defineTool({
  id: "seo_article",
  specId: "F-T3-03",
  tier: "T3",
  titleRu: "SEO-статья",
  descriptionRu:
    "Статья по теме и семантическому ядру: структура H2/H3, мета, FAQ, ключевые фразы; результат — .docx.",
  schema: articleInputSchema,
  buildUnits(input) {
    return [
      {
        kind: "content_generate",
        payload: { mode: "article", ...input },
        laneContext: {},
        costEstimate: LLM_CALL_CREDITS,
      },
    ];
  },
});

export const geoMaterials = defineTool({
  id: "geo_materials",
  specId: "F-T3-03",
  tier: "T3",
  titleRu: "GEO-материалы",
  descriptionRu:
    "Темы, промпты для генеративных движков и цитируемый материал (answer-first, FAQ, llms.txt); результат — .docx.",
  schema: geoInputSchema,
  buildUnits(input) {
    return [
      {
        kind: "content_generate",
        payload: { mode: "geo", ...input },
        laneContext: {},
        costEstimate: LLM_CALL_CREDITS,
      },
    ];
  },
});

export const T3_TOOLS = [seoArticle, geoMaterials];
