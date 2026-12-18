import { z } from "zod";
import {
  CONTENT_STATES,
  CONTENT_VERSION_STAGES,
  contentStateSchema,
  contentVersionStageSchema,
  uuidSchema,
  type ContentState,
  type ContentVersionStage,
} from "@seo/shared";
import { articleSchema } from "../schema";

export {
  CONTENT_STATES,
  CONTENT_VERSION_STAGES,
  contentStateSchema,
  contentVersionStageSchema,
};
export type { ContentState, ContentVersionStage };

const httpUrlSchema = z.url().max(2048).refine((value) => {
  const url = new URL(value);
  return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
}, { message: "Нужен HTTP(S)-URL без логина и пароля" });

export const contentSourceSchema = z.object({
  id: z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),
  url: httpUrlSchema,
  title: z.string().trim().min(1).max(500),
  excerpt: z.string().trim().min(1).max(20_000),
  publishedAt: z.iso.date().optional(),
  checkedAt: z.iso.datetime({ offset: true }).optional(),
  license: z.string().trim().max(200).optional(),
});
export type ContentSource = z.infer<typeof contentSourceSchema>;

export const contentCitationSchema = z.object({
  claim: z.string().trim().min(1).max(1_000),
  sourceIds: z.array(z.string().min(1).max(80)).min(1).max(10),
});
export type ContentCitation = z.infer<typeof contentCitationSchema>;

export const contentArticleSchema = articleSchema.extend({
  citations: z.array(contentCitationSchema).max(100).default([]),
});
export type ContentArticle = z.infer<typeof contentArticleSchema>;

export const contentPlanInputSchema = z.object({
  projectId: uuidSchema,
  contentId: uuidSchema.optional(),
  refreshFromVersionId: uuidSchema.optional(),
  refreshReason: z.string().trim().max(2_000).optional(),
  brand: z.string().trim().min(1).max(200),
  topic: z.string().trim().min(3).max(300),
  region: z.string().trim().min(1).max(32).default("213"),
  slug: z.string().trim().min(1).max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  primaryUrl: httpUrlSchema.optional(),
  language: z.string().min(2).max(16).default("ru"),
  articleType: z.enum(["informational", "commercial"]).default("informational"),
  wordCount: z.int().min(1_200).max(6_000).default(3_000),
  tone: z.string().trim().max(200).optional(),
  semanticCore: z.array(z.string().trim().min(1).max(300)).max(200).default([]),
  sources: z.array(contentSourceSchema).max(50).default([]),
  ownerId: uuidSchema.optional(),
  authorName: z.string().trim().min(1).max(200).optional(),
  authorRole: z.string().trim().min(1).max(200).optional(),
  authorProfileUrl: httpUrlSchema.optional(),
  lastmod: z.iso.date().optional(),
  keywordSetId: uuidSchema.optional(),
  clusterId: uuidSchema.optional(),
  device: z.enum(["desktop", "mobile", "tablet"]).default("desktop"),
  engine: z.enum(["yandex", "google"]).default("yandex"),
  method: z.enum(["auto", "cloud", "browser"]).default("auto"),
});
export type ContentPlanInput = z.infer<typeof contentPlanInputSchema>;

export const contentProduceInputSchema = contentPlanInputSchema.refine(
  (value) => (!value.refreshFromVersionId || (Boolean(value.contentId) && Boolean(value.refreshReason))),
  { message: "Для refresh нужны contentId, refreshFromVersionId и refreshReason", path: ["refreshReason"] },
);
export type ContentProduceInput = z.infer<typeof contentProduceInputSchema>;

export const contentReviewInputSchema = z.object({
  contentId: uuidSchema,
  versionId: uuidSchema,
  decision: z.enum(["approve", "reject", "request_changes"]),
  comment: z.string().trim().max(4_000).optional(),
});

export const publicationTargetSchema = z.object({
  projectId: uuidSchema,
  name: z.string().trim().min(1).max(200),
  adapter: z.literal("github_pr"),
  repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  baseBranch: z.string().trim().min(1).max(200).default("main"),
  contentPath: z.string().trim().min(1).max(500).default("content/articles"),
  liveUrl: httpUrlSchema,
  credentialId: uuidSchema,
  enabled: z.boolean().default(true),
});
export type PublicationTargetInput = z.infer<typeof publicationTargetSchema>;

export const contentReleaseInputSchema = z.object({
  projectId: uuidSchema.optional(),
  contentId: uuidSchema,
  versionId: uuidSchema,
  targetId: uuidSchema,
  operation: z.enum(["publish", "rollback"]).default("publish"),
});
export type ContentReleaseInput = z.infer<typeof contentReleaseInputSchema>;

export const contentBriefSchema = z.object({
  topic: z.string(),
  region: z.string(),
  engine: z.string(),
  device: z.string(),
  semanticCore: z.array(z.string()),
  sources: z.array(contentSourceSchema),
  sourceRefs: z.array(z.string()),
  serp: z.array(z.unknown()),
  notes: z.array(z.string()),
});
export type ContentBrief = z.infer<typeof contentBriefSchema>;

export interface ContentVersionSnapshot {
  id: string;
  itemId: string;
  projectId: string;
  versionNo: number;
  stage: ContentVersionStage;
  content: unknown;
  metadata: Record<string, unknown>;
  contentHash: string;
  schemaVersion: string;
  promptVersion: string | null;
  model: string | null;
  parentVersionId: string | null;
  runId: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface ContentItemSnapshot {
  id: string;
  workspaceId: string;
  projectId: string;
  kind: "article";
  language: string;
  slug: string;
  primaryUrl: string | null;
  ownerId: string;
  status: ContentState;
  revision: number;
  draftVersionId: string | null;
  liveVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
