import { z } from "zod";

/**
 * Контракт результата SEO-аудита (audit.json) по методике «SEO-center».
 * Источник — донорский .opencode/rules/audit-rules.md (seo-center, SHA 459da797..):
 * схема points[].issues[] с severity high|medium|low. См. THIRD_PARTY_NOTICES.md.
 */

export const auditSeveritySchema = z.enum(["high", "medium", "low"]);
export type AuditSeverity = z.infer<typeof auditSeveritySchema>;

export const auditIssueSchema = z.object({
  title: z.string(),
  severity: auditSeveritySchema,
  urls: z.array(z.string()).max(200),
  fix: z.string(),
  count: z.number().int().nonnegative(),
});
export type AuditIssue = z.infer<typeof auditIssueSchema>;

export const auditPointSchema = z.object({
  point: z.string().min(1),
  title: z.string(),
  checkedPages: z.number().int().nonnegative(),
  summary: z.string(),
  positive: z.array(z.string()),
  issues: z.array(auditIssueSchema),
});
export type AuditPoint = z.infer<typeof auditPointSchema>;

export const auditReportSchema = z.object({
  host: z.string(),
  site: z.string().url(),
  generatedAt: z.string(),
  summary: z.string(),
  points: z.array(auditPointSchema),
});
export type AuditReport = z.infer<typeof auditReportSchema>;

/** Валидация произвольного JSON из audit.json. Ошибки — по одному на вопрос. */
export function parseAuditReport(input: unknown): AuditReport {
  return auditReportSchema.parse(input);
}
