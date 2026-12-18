import { z } from "zod";

/**
 * Схемы структурированного ответа LLM (§9.3). Провайдер валидирует ответ
 * этой схемой, поэтому всё, что попадает в отчёт, уже проверено.
 *
 * Модель не создаёт факты: поля `notes` существуют, чтобы она могла честно
 * сказать «данных нет», а не выдумать цифру (§28.8).
 */

export const articleSectionSchema = z
  .object({
    heading: z.string().min(1).max(300),
    /** 2 — H2, 3 — H3. */
    level: z.number().int().min(2).max(3).default(2),
    paragraphs: z.array(z.string().min(1).max(4_000)).max(12).default([]),
    bullets: z.array(z.string().min(1).max(600)).max(20).default([]),
  })
  // Раздел без текста — это оглавление, а не статья: без абзаца/списка
  // ответ считается невалидным и провайдер переспрашивает.
  .superRefine((section, ctx) => {
    if (section.paragraphs.length === 0 && section.bullets.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["paragraphs"],
        message: "section must contain at least one paragraph or bullet",
      });
    }
  });

export const faqItemSchema = z.object({
  question: z.string().min(1).max(300),
  answer: z.string().min(1).max(2_000),
});

export const articleSchema = z.object({
  title: z.string().min(1).max(200),
  slug: z.string().min(1).max(200),
  metaTitle: z.string().min(1).max(120),
  metaDescription: z.string().min(1).max(300),
  intro: z.string().min(1).max(3_000),
  sections: z.array(articleSectionSchema).min(3).max(20),
  faq: z.array(faqItemSchema).max(10).default([]),
  keyPhrases: z.array(z.string().min(1).max(200)).max(50).default([]),
  cta: z.string().min(1).max(1_000).nullable().default(null),
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type ArticleSection = z.infer<typeof articleSectionSchema>;
export type FaqItem = z.infer<typeof faqItemSchema>;
export type ArticleOutput = z.infer<typeof articleSchema>;

export const geoTopicSchema = z.object({
  title: z.string().min(1).max(300),
  /** Интент темы: informational/commercial/... либо свободная формулировка. */
  intent: z.string().min(1).max(100).default("informational"),
  cluster: z.string().max(200).default(""),
  queries: z.array(z.string().min(1).max(300)).max(20).default([]),
});

export const geoPromptSchema = z.object({
  prompt: z.string().min(1).max(1_000),
  engine: z.string().min(1).max(40),
  intent: z.string().max(200).default(""),
});

export const geoKeyFactSchema = z.object({
  claim: z.string().min(1).max(600),
  /** На чём основано утверждение: переданные входные данные, не домысел. */
  evidence: z.string().min(1).max(600),
});

export const geoMaterialSchema = z.object({
  title: z.string().min(1).max(200),
  /** Ответ-first абзац: то, что движок может процитировать целиком. */
  summary: z.string().min(1).max(3_000),
  keyFacts: z.array(geoKeyFactSchema).min(1).max(20),
  qa: z.array(faqItemSchema).max(15).default([]),
  /** Готовый к цитированию блок с атрибуцией. */
  citationBlock: z.string().min(1).max(4_000),
  /** Фрагмент для llms.txt (AEO). */
  llmsTxtSnippet: z.string().min(1).max(2_000),
});

export const geoMaterialsSchema = z.object({
  topics: z.array(geoTopicSchema).min(1).max(50),
  prompts: z.array(geoPromptSchema).min(1).max(100),
  material: geoMaterialSchema,
  notes: z.array(z.string().min(1).max(500)).max(10).default([]),
});

export type GeoTopic = z.infer<typeof geoTopicSchema>;
export type GeoPrompt = z.infer<typeof geoPromptSchema>;
export type GeoKeyFact = z.infer<typeof geoKeyFactSchema>;
export type GeoMaterial = z.infer<typeof geoMaterialSchema>;
export type GeoMaterialsOutput = z.infer<typeof geoMaterialsSchema>;

/** Версия схем ответа: меняется вместе с `PROMPT_VERSION`. */
export const CONTENT_SCHEMA_VERSION = "content.schema.v2";
