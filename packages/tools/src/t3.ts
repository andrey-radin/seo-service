import { articleInputSchema, geoInputSchema, metaTagEditInputSchema, topicsInputSchema } from "@seo/content";
import { chatPayloadSchema } from "@seo/retrieval";
import { creditsFor } from "@seo/shared";
import { z } from "zod";
import { defineTool } from "./types";

/**
 * T3 — LLM-контент и GEO-материалы (F-T3-03), agent-чат (F-T3-04).
 *
 * `seo_article`/`geo_materials` ставят один сервисный unit `content_generate`:
 * вызов LLM, кэш по (project, input, promptVersion, model) и `.docx`-отчёт.
 * Wordstat не собирается заново — читается из глобального кэша.
 *
 * `project_chat` — read-only чат по данным проекта: retrieval по строкам БД →
 * LLM с цитатами-`ref`. Данные не меняются, поэтому действие безопасно без
 * подтверждения (ТЗ §F-T3-04).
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

export const seoMetatags = defineTool({
  id: "seo_metatags",
  specId: "F-T3-05",
  tier: "T3",
  titleRu: "Метатеги по семантике",
  descriptionRu:
    "Title и description по кластерам семантического ядра: формула «запрос | уточнение | бренд», длины и точка по правилам, частотность — только из кэша Wordstat; результат — таблица CSV.",
  schema: metaTagEditInputSchema,
  buildUnits(input) {
    return [
      {
        kind: "meta_tag_edit",
        payload: { ...input },
        laneContext: {},
        costEstimate: LLM_CALL_CREDITS,
      },
    ];
  },
});

export const seoTopics = defineTool({
  id: "seo_topics",
  specId: "F-T3-03",
  tier: "T3",
  titleRu: "Темы для статей",
  descriptionRu:
    "Уникальные темы для блога по нише и семантическому ядру: H2-структура, ключи из ядра, intent, обоснование уникальности; частотность — только из кэша Wordstat; результат — таблица CSV.",
  schema: topicsInputSchema,
  buildUnits(input) {
    return [
      {
        kind: "topics_generate",
        payload: { ...input },
        laneContext: {},
        costEstimate: LLM_CALL_CREDITS,
      },
    ];
  },
});

export const projectChat = defineTool({
  id: "project_chat",
  specId: "F-T3-04",
  tier: "T3",
  titleRu: "Чат по проекту",
  descriptionRu:
    "Read-only вопрос по данным проекта (краул, находки, позиции, фильтры, нейро-видимость, конкуренты, TO DO) с цитатами-ссылками на источники.",
  schema: chatPayloadSchema,
  buildUnits(input) {
    return [
      {
        kind: "project_chat",
        payload: { projectId: input.projectId, question: input.question, topK: input.topK },
        laneContext: {},
        costEstimate: LLM_CALL_CREDITS,
      },
    ];
  },
});

export const embeddingBuild = defineTool({
  id: "embedding_build",
  specId: "F-T3-02",
  tier: "T3",
  titleRu: "Векторные подписи проекта",
  descriptionRu:
    "Строит векторные подписи фрагментов проекта в pgvector для гибридного поиска в чате. Без внешнего ключа работает локальный детерминированный провайдер.",
  schema: z.object({ projectId: z.string().uuid() }),
  buildUnits(input) {
    return [
      { kind: "embedding_build", payload: { ...input }, laneContext: {}, costEstimate: 0 },
    ];
  },
});

export const T3_TOOLS = [
  seoArticle,
  geoMaterials,
  seoMetatags,
  seoTopics,
  projectChat,
  embeddingBuild,
];
