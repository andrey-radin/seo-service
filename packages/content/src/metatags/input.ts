import { z } from "zod";
import { uuidSchema } from "@seo/shared";

/**
 * PH-01, волна 2, навык `seo-metatags` — «Составление метатегов по семантике».
 *
 * Одна Zod-схема — источник правды и для карточки инструмента
 * (`packages/tools`), и для разбора payload в воркере, как у `content_generate`.
 * `projectId` обязателен: результат кэшируется как `scope=client` (§28.56).
 */

export const META_TAG_LIMITS = {
  maxPages: 200,
  maxQueriesPerPage: 100,
} as const;

/** Целевая страница: URL + текущие метатеги (или «не проверялась») + кластер запросов. */
export const metaTagPageSchema = z.object({
  url: z.string().min(1).max(2048),
  /** Текущий title; null — страница не индексирована/не проверялась (честный null, §28.8). */
  title: z.string().max(500).nullable().default(null),
  /** Текущий description; null — отсутствует. */
  description: z.string().max(1_000).nullable().default(null),
  /** Кластер запросов семантического ядра, привязанных к странице. */
  queries: z
    .array(z.string().trim().min(1).max(300))
    .min(1)
    .max(META_TAG_LIMITS.maxQueriesPerPage),
});

export type MetaTagPage = z.infer<typeof metaTagPageSchema>;

export const metaTagEditInputSchema = z.object({
  projectId: uuidSchema,
  brand: z.string().trim().min(1).max(200),
  region: z.string().trim().min(1).max(32).default("213"),
  /** Читать частотность Wordstat из глобального кэша (§5.8), а не собирать заново. */
  useWordstat: z.boolean().default(false),
  pages: z.array(metaTagPageSchema).min(1).max(META_TAG_LIMITS.maxPages),
  /** Дополнительная инструкция по стилю (не факты). */
  tone: z.string().trim().min(1).max(200).optional(),
});

export type MetaTagEditInput = z.infer<typeof metaTagEditInputSchema>;
