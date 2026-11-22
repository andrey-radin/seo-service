import { z } from "zod";

/**
 * Схема структурированного ответа LLM для рубрики метатегов (§9.3).
 * Провайдер валидирует ответ этой схемой, поэтому в отчёт попадает только
 * проверенное. Модель не создаёт факты: поле `notes` существует, чтобы честно
 * сказать «данных не хватает», а не выдумать запрос (§28.8).
 */

export const metaTagRowSchema = z.object({
  /** URL должен повторять один из переданных страниц; новых URL модель не придумывает. */
  url: z.string().min(1).max(2048),
  /** Составленный title (правило рубрики — 50–70 символов, см. промпт). */
  newTitle: z.string().min(1).max(120),
  /** Составленный description (правило рубрики — до 200 символов). */
  newDescription: z.string().min(1).max(300),
  /** Какие запросы кластера легли в title/description. */
  keysUsed: z.array(z.string().min(1).max(300)).max(20).default([]),
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type MetaTagRow = z.infer<typeof metaTagRowSchema>;

export const metaTagEditSchema = z.object({
  rows: z.array(metaTagRowSchema).min(1).max(200),
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type MetaTagEditOutput = z.infer<typeof metaTagEditSchema>;

/** Версия схемы ответа: меняется вместе с `META_TAG_PROMPT_VERSION`. */
export const META_TAG_SCHEMA_VERSION = "metatags.schema.v1";
