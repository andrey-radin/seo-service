import { z } from "zod";

/**
 * Схема структурированного ответа LLM для рубрики тем (§9.3).
 * Модель не создаёт факты: ключи берутся только из семантического ядра, поле
 * `notes` существует, чтобы честно пометить «данных не хватает» (§28.8).
 */

export const topicIntentSchema = z.enum(["informational", "commercial", "transactional"]);

export const topicRowSchema = z.object({
  /** Заголовок будущей статьи. */
  title: z.string().min(1).max(300),
  intent: topicIntentSchema.default("informational"),
  /** Структура статьи: H2-пункты. */
  h2: z.array(z.string().min(1).max(200)).min(2).max(10),
  /** Запросы из семантического ядра темы (донор: 6–11, равномерно по частотности). */
  keywords: z.array(z.string().min(1).max(300)).min(1).max(20),
  /** Почему тема уникальна: отсутствует среди исключённых/конкурентных. */
  whyUnique: z.string().min(1).max(800),
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type TopicRow = z.infer<typeof topicRowSchema>;

export const topicsOutputSchema = z.object({
  topics: z.array(topicRowSchema).min(1).max(50),
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type TopicsOutput = z.infer<typeof topicsOutputSchema>;

/** Версия схемы ответа: меняется вместе с `TOPICS_PROMPT_VERSION`. */
export const TOPICS_SCHEMA_VERSION = "topics.schema.v1";
