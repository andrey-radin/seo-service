import { z } from "zod";
import { uuidSchema } from "@seo/shared";

/**
 * F-T3-04: вход и ответ agent-чата.
 *
 * `projectId` обязателен: чат читает данные проекта, а не «что-нибудь».
 * Вопрос ограничен по длине, потому что он попадает в промпт целиком.
 */

export const CHAT_LIMITS = {
  minQuestion: 3,
  maxQuestion: 1_000,
  defaultTopK: 12,
  maxTopK: 30,
  maxAnswerChars: 6_000,
  maxCitations: 20,
  maxFollowUps: 5,
} as const;

export const chatPayloadSchema = z.object({
  projectId: uuidSchema,
  question: z.string().trim().min(CHAT_LIMITS.minQuestion).max(CHAT_LIMITS.maxQuestion),
  topK: z.int().min(1).max(CHAT_LIMITS.maxTopK).default(CHAT_LIMITS.defaultTopK),
});

export type ChatPayload = z.infer<typeof chatPayloadSchema>;

export const chatCitationSchema = z.object({
  /** `ref` фрагмента из выдачи — не свободный текст. */
  ref: z.string().min(1).max(300),
  /** Что именно взято из фрагмента (одна короткая фраза). */
  note: z.string().max(300).default(""),
});

export const chatAnswerSchema = z.object({
  answer: z.string().min(1).max(CHAT_LIMITS.maxAnswerChars),
  citations: z.array(chatCitationSchema).max(CHAT_LIMITS.maxCitations).default([]),
  /**
   * `true` — во фрагментах нет ответа. Это не ошибка: модель обязана так
   * сказать, вместо того чтобы додумать данные (§28.8).
   */
  insufficientData: z.boolean().default(false),
  followUps: z.array(z.string().min(1).max(300)).max(CHAT_LIMITS.maxFollowUps).default([]),
});

export type ChatCitation = z.infer<typeof chatCitationSchema>;
export type ChatAnswer = z.infer<typeof chatAnswerSchema>;

/** Версия схемы ответа: меняется вместе с `CHAT_PROMPT_VERSION`. */
export const CHAT_SCHEMA_VERSION = "project_chat.schema.v1";
