import { z } from "zod";
import { collectionMethodSchema, engineSchema, uuidSchema } from "@seo/shared";

/** Переиспользуемые Zod-фрагменты входов инструментов. */

export const regionSchema = z.string().min(1).max(32);
export const deviceSchema = z.enum(["desktop", "mobile", "tablet"]).default("desktop");
export const methodSchema = collectionMethodSchema;
export const serpEngineSchema = z.enum(["yandex", "google"]);
export const neuroEngineSchema = engineSchema;

/** Патч v3.8.1: 10 движков нейро (9 целевых + qwen legacy). */
export const NEURO_ENGINE_LIMIT = 10;

export const phrasesSchema = (max: number) =>
  z
    .array(z.string().trim().min(1).max(500))
    .min(1)
    .max(max)
    .refine((values) => new Set(values.map((value) => value.toLowerCase())).size === values.length, {
      message: "duplicate phrases are not allowed",
    });

export const urlsSchema = (max: number) =>
  z
    .array(z.url().max(2048))
    .min(1)
    .max(max)
    .refine((values) => new Set(values).size === values.length, {
      message: "duplicate URLs are not allowed",
    });

export const depthSchema = (min: number, max: number) => z.int().min(min).max(max);

export const projectIdRefSchema = uuidSchema.optional();

export const importFileRefSchema = z.object({
  importFileId: uuidSchema,
  originalName: z.string().min(1).max(255),
  sizeBytes: z.int().min(1).max(50 * 1024 * 1024).optional(),
});

export const mappingSchema = z.object({
  mappingId: uuidSchema.optional(),
  columns: z.record(z.string(), z.string().min(1)).default({}),
  duplicateMode: z.enum(["skip", "update"]).default("skip"),
});

export const minusWordsSchema = z.array(z.string().trim().min(1).max(100)).max(500).default([]);

export const regionDeviceSchema = z.object({
  region: regionSchema,
  device: deviceSchema,
  engine: serpEngineSchema.default("yandex"),
});

export const limitSchema = (min: number, max: number) => z.int().min(min).max(max);
