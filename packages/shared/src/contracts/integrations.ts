import { z } from "zod";

/**
 * Контракты внешних интеграций (§10, §11). Порт донорского
 * lib/integrations.ts (seo-center, SHA 459da797..), см. THIRD_PARTY_NOTICES.md.
 * Виды закрыты: psi | gsc | webmaster | metrika | wordstat (соответствует
 * CREDENTIAL_PROVIDERS в contracts/common.ts).
 */

export const INTEGRATION_KINDS = ["psi", "gsc", "webmaster", "metrika", "wordstat"] as const;
export const integrationKindSchema = z.enum(INTEGRATION_KINDS);
export type IntegrationKind = z.infer<typeof integrationKindSchema>;

export const integrationResultSchema = z.object({
  ok: z.boolean(),
  kind: integrationKindSchema,
  summary: z.string(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});
export type IntegrationResult = z.infer<typeof integrationResultSchema>;

/** Безопасная нормализация результата: если data не serializable — отбрасываем. */
export function safeIntegrationResult(input: IntegrationResult): IntegrationResult {
  const parsed = integrationResultSchema.safeParse(input);
  return parsed.success ? parsed.data : { ok: false, kind: input.kind, summary: input.summary, error: "invalid integration result" };
}

// --- PSI (PageSpeed Insights) ---

export const psiScoresSchema = z.object({
  performance: z.number().int().nullable(),
  seo: z.number().int().nullable(),
  accessibility: z.number().int().nullable(),
  bestPractices: z.number().int().nullable(),
});
export type PsiScores = z.infer<typeof psiScoresSchema>;

export const psiLabSchema = z.object({
  lcpMs: z.number().nullable(),
  cls: z.number().nullable(),
  inpMs: z.number().nullable(),
  tbtMs: z.number().nullable(),
});
export type PsiLab = z.infer<typeof psiLabSchema>;

export const psiFieldSchema = z
  .object({
    lcpMs: z.number().nullable(),
    cls: z.number().nullable(),
    inpMs: z.number().nullable(),
  })
  .nullable();
export type PsiField = z.infer<typeof psiFieldSchema>;

export const psiDataSchema = z.object({
  url: z.string(),
  strategy: z.enum(["mobile", "desktop"]),
  scores: psiScoresSchema,
  lab: psiLabSchema,
  field: psiFieldSchema,
});
export type PsiData = z.infer<typeof psiDataSchema>;

// --- GSC (Google Search Console) ---

export const gscSiteSchema = z.object({
  siteUrl: z.string(),
  permissionLevel: z.string(),
});
export type GscSite = z.infer<typeof gscSiteSchema>;

export const gscQueryRowSchema = z.object({
  query: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number(),
  position: z.number(),
});
export type GscQueryRow = z.infer<typeof gscQueryRowSchema>;

export const gscSitesDataSchema = z.object({ sites: z.array(gscSiteSchema) });
export const gscQueriesDataSchema = z.object({ queries: z.array(gscQueryRowSchema) });

// --- Яндекс.Вебмастер ---

export const webmasterHostSchema = z.object({
  hostId: z.string(),
  url: z.string(),
  verified: z.boolean(),
});
export type WebmasterHost = z.infer<typeof webmasterHostSchema>;

export const webmasterPointSchema = z.object({
  date: z.string(),
  searchablePages: z.number(),
  excludedPages: z.number().nullable(),
});
export type WebmasterPoint = z.infer<typeof webmasterPointSchema>;

export const webmasterHostsDataSchema = z.object({ hosts: z.array(webmasterHostSchema) });
export const webmasterIndexingDataSchema = z.object({
  hostId: z.string(),
  latest: webmasterPointSchema.nullable(),
  trend: z.enum(["up", "down", "flat"]),
  change: z.number(),
  points: z.array(webmasterPointSchema),
});

// --- Яндекс.Метрика ---

export const metrikaTotalsSchema = z.object({
  counterId: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  visits: z.number(),
  users: z.number(),
  pageviews: z.number(),
});
export type MetrikaTotals = z.infer<typeof metrikaTotalsSchema>;

export const metrikaSourceRowSchema = z.object({
  source: z.string(),
  visits: z.number(),
  users: z.number(),
  pageviews: z.number(),
});
export type MetrikaSourceRow = z.infer<typeof metrikaSourceRowSchema>;

export const metrikaGoalRowSchema = z.object({
  goalId: z.string(),
  goalName: z.string(),
  visits: z.number(),
  conversionRate: z.number(),
});
export type MetrikaGoalRow = z.infer<typeof metrikaGoalRowSchema>;

export const metrikaSummaryDataSchema = metrikaTotalsSchema;
export const metrikaSourcesDataSchema = z.object({
  counterId: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  sources: z.array(metrikaSourceRowSchema),
});
export const metrikaGoalsDataSchema = z.object({
  counterId: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  goals: z.array(metrikaGoalRowSchema),
});

export const metrikaPeriodSchema = z.object({
  from: z.string(),
  to: z.string(),
  visits: z.number(),
  users: z.number(),
  pageviews: z.number(),
  bounceRate: z.number(),
});
export type MetrikaPeriod = z.infer<typeof metrikaPeriodSchema>;

export const metrikaChangeSchema = z.object({
  visits: z.number(),
  visitsPct: z.number().nullable(),
  users: z.number(),
  usersPct: z.number().nullable(),
  pageviews: z.number(),
  pageviewsPct: z.number().nullable(),
});
export type MetrikaChange = z.infer<typeof metrikaChangeSchema>;

export const metrikaCompareDataSchema = z.object({
  counterId: z.string(),
  period1: metrikaPeriodSchema,
  period2: metrikaPeriodSchema,
  change: metrikaChangeSchema,
});

// --- Яндекс.Вордстат (Search API v2) ---

export const wordstatPhraseSchema = z.object({
  phrase: z.string(),
  frequency: z.number(),
  region: z.unknown().nullable(),
});
export type WordstatPhrase = z.infer<typeof wordstatPhraseSchema>;

export const wordstatFrequencyDataSchema = z.object({ phrases: z.array(wordstatPhraseSchema) });
