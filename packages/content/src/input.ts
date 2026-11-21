import { z } from "zod";
import { uuidSchema } from "@seo/shared";

/**
 * F-T3-03: входы LLM-контента. Одна Zod-схема — источник правды и для
 * карточки инструмента (`packages/tools`), и для разбора payload в воркере.
 *
 * `projectId` обязателен: результат кэшируется как `scope=client` (§28.56),
 * а client-кэш без project_id запрещён.
 */

export const CONTENT_MODES = ["article", "geo"] as const;
export const contentModeSchema = z.enum(CONTENT_MODES);
export type ContentMode = z.infer<typeof contentModeSchema>;

export const ARTICLE_TYPES = ["informational", "commercial"] as const;
export const articleTypeSchema = z.enum(ARTICLE_TYPES);
export type ArticleType = z.infer<typeof articleTypeSchema>;

export const CONTENT_LIMITS = {
  minWordCount: 1_200,
  maxWordCount: 6_000,
  defaultWordCount: 3_000,
  maxSemanticCore: 200,
  maxSeedPrompts: 50,
  maxTopics: 50,
  maxGeoPrompts: 100,
} as const;

const semanticCoreSchema = z
  .array(z.string().trim().min(1).max(300))
  .max(CONTENT_LIMITS.maxSemanticCore)
  .default([]);

const commonFields = {
  projectId: uuidSchema,
  brand: z.string().trim().min(1).max(200),
  topic: z.string().trim().min(3).max(300),
  region: z.string().trim().min(1).max(32).default("213"),
  semanticCore: semanticCoreSchema,
  /** Читать частотность из глобального кэша Wordstat, а не собирать заново. */
  useWordstat: z.boolean().default(false),
} as const;

export const articleInputSchema = z.object({
  ...commonFields,
  articleType: articleTypeSchema.default("informational"),
  wordCount: z
    .int()
    .min(CONTENT_LIMITS.minWordCount)
    .max(CONTENT_LIMITS.maxWordCount)
    .default(CONTENT_LIMITS.defaultWordCount),
  /** Дополнительная инструкция по тону/стилю (не факты). */
  tone: z.string().trim().min(1).max(200).optional(),
});

export type ArticleInput = z.infer<typeof articleInputSchema>;

export const geoInputSchema = z.object({
  ...commonFields,
  /** Сколько тем сгенерировать. */
  count: z.int().min(1).max(CONTENT_LIMITS.maxTopics).default(10),
  /** Движки, под которые формулируются GEO-промпты. */
  engines: z
    .array(z.string().trim().min(1).max(40))
    .min(1)
    .max(6)
    .default(["chatgpt", "perplexity"]),
  /** Пользовательские промпты-заготовки: расширяются, а не заменяются. */
  seedPrompts: z
    .array(z.string().trim().min(1).max(1_000))
    .max(CONTENT_LIMITS.maxSeedPrompts)
    .default([]),
});

export type GeoInput = z.infer<typeof geoInputSchema>;

/**
 * Payload unit-джобы `content_generate`. `mode` выбирает схему ответа LLM,
 * поэтому поля обоих режимов живут рядом, а не в union: так проще валидировать
 * то, что реально пришло из очереди.
 */
export const contentPayloadSchema = z.object({
  mode: contentModeSchema,
  ...commonFields,
  articleType: articleTypeSchema.default("informational"),
  wordCount: z
    .int()
    .min(CONTENT_LIMITS.minWordCount)
    .max(CONTENT_LIMITS.maxWordCount)
    .default(CONTENT_LIMITS.defaultWordCount),
  tone: z.string().trim().min(1).max(200).optional(),
  count: z.int().min(1).max(CONTENT_LIMITS.maxTopics).default(10),
  engines: z
    .array(z.string().trim().min(1).max(40))
    .min(1)
    .max(6)
    .default(["chatgpt", "perplexity"]),
  seedPrompts: z
    .array(z.string().trim().min(1).max(1_000))
    .max(CONTENT_LIMITS.maxSeedPrompts)
    .default([]),
});

export type ContentPayload = z.infer<typeof contentPayloadSchema>;
