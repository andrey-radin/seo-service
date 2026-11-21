import type { LlmUsage } from "@seo/llm";
import type { ArticleType, ContentMode } from "./input";
import type { ArticleOutput, GeoMaterialsOutput } from "./schema";

/** Отчёт шага `content_generate` → `manifest.content`. */

export interface ContentWordstatRow {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface ContentWordstatState {
  requested: boolean;
  rows: ContentWordstatRow[];
  note: string | null;
}

export interface ContentDocumentRef {
  format: "docx";
  path: string;
  bytes: number;
}

export interface ContentReport {
  status: "done" | "unavailable";
  mode: ContentMode;
  model: string | null;
  promptVersion: string;
  /** Ответ взят из llm_cache — повторного вызова провайдера не было. */
  cached: boolean;
  usage: LlmUsage | null;
  costUsd: number | null;
  reason: string | null;
  generatedAt: string;
  brand: string;
  topic: string;
  region: string;
  articleType: ArticleType | null;
  wordCount: number | null;
  count: number | null;
  engines: string[] | null;
  wordstat: ContentWordstatState;
  article: ArticleOutput | null;
  geo: GeoMaterialsOutput | null;
  document: ContentDocumentRef | null;
  notes: string[];
}
