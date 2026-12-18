import { z } from "zod";
import { uuidSchema } from "@seo/shared";

/**
 * PH-01, волна 2, навык `seo-topics` — «Темы для статей».
 *
 * Одна Zod-схема — источник правды и для карточки инструмента
 * (`packages/tools`), и для разбора payload в воркере. `projectId` обязателен:
 * результат кэшируется как `scope=client` (§28.56). Вход — семантическое ядро и
 * контекст ниши, а не сеть: sitemap/статьи/конкуренты донорского навыка приходят
 * извне как списки `excludedTopics`/`competitorTopics` (или честно отсутствуют).
 */

export const TOPICS_LIMITS = {
  maxCount: 50,
  maxCore: 500,
  maxExcluded: 200,
  maxCompetitorTopics: 100,
} as const;

export const topicsInputSchema = z.object({
  projectId: uuidSchema,
  brand: z.string().trim().min(1).max(200),
  /** Ниша/тема сайта, вокруг которой строятся темы. */
  topic: z.string().trim().min(3).max(300),
  region: z.string().trim().min(1).max(32).default("213"),
  /** Сколько тем сгенерировать. */
  count: z.int().min(1).max(TOPICS_LIMITS.maxCount).default(10),
  semanticCore: z
    .array(z.string().trim().min(1).max(300))
    .max(TOPICS_LIMITS.maxCore)
    .default([]),
  /** Читать частотность Wordstat из глобального кэша (§5.8), а не собирать заново. */
  useWordstat: z.boolean().default(false),
  /** Уже существующие/использованные темы — новые не пересекаются с ними (донор: used-topics + existing-articles). */
  excludedTopics: z
    .array(z.string().trim().min(1).max(300))
    .max(TOPICS_LIMITS.maxExcluded)
    .default([]),
  /** Как темы раскрыты у конкурентов (донор: competitors). */
  competitorTopics: z
    .array(z.string().trim().min(1).max(300))
    .max(TOPICS_LIMITS.maxCompetitorTopics)
    .default([]),
});

export type TopicsInput = z.infer<typeof topicsInputSchema>;
