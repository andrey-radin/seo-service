import { z } from "zod";

/** Единый набор перечислений ТЗ §5–§6. Никаких «открытых» строковых статусов. */

export const SEVERITIES = ["info", "warning", "critical"] as const;
export const severitySchema = z.enum(SEVERITIES);
export type SeverityLevel = z.infer<typeof severitySchema>;

export const RUN_KINDS = ["audit", "tool", "pipeline", "import", "neuro"] as const;
export const runKindSchema = z.enum(RUN_KINDS);
export type RunKind = z.infer<typeof runKindSchema>;

export const RUN_STATUSES = [
  "queued",
  "running",
  "paused",
  "done",
  "partial",
  "failed",
  "cancelled",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_RUN_STATUSES = ["done", "partial", "failed", "cancelled"] as const;
export type TerminalRunStatus = (typeof TERMINAL_RUN_STATUSES)[number];

export function isTerminalRunStatus(status: string): status is TerminalRunStatus {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}

export const JOB_STATUSES = [
  "queued",
  "running",
  "paused",
  "done",
  "failed",
  "dead",
  "cancelled",
] as const;
export const jobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof jobStatusSchema>;

/** Полный список kind из ТЗ §6. Закрытое множество. */
export const JOB_KINDS = [
  "crawl",
  "checks",
  "integration_sync",
  "psi_bulk",
  "speller_check",
  "languagetool_check",
  "ai_bot_logs",
  "token_refresh",
  "wordstat_collect",
  "embedding_build",
  "serp_collect",
  "serp_position_check",
  "suggest_collect",
  "index_check",
  "index_submit",
  "iks_fetch",
  "domain_fact_check",
  "competitor_discovery",
  "competitor_semantics",
  "topvisor_import",
  "generic_import",
  "tool_run",
  "pipeline_orchestrator",
  "llm_interpret",
  "content_generate",
  "content_plan",
  "content_brief",
  "content_draft",
  "content_edit",
  "content_fact_check",
  "content_gate",
  "content_publish",
  "content_verify",
  "content_rollback",
  "content_refresh",
  "near_duplicate_audit",
  "image_cover",
  "image_render",
  "growth_advice",
  "strategy_advise",
  "schedule_tick",
  "notification_deliver",
  "meta_tag_edit",
  "topics_generate",
  "project_chat",
  "report_render",
  "lemma",
  "list_ops",
  "text_analysis",
  "cluster_by_top",
  "query_analysis",
  "filters_check",
  "mirrors_check",
  "subdomains_enum",
  "extra_audit",
  "semantic_similarity",
  "tz_copywriting",
  "site_structure",
  "optimization_score",
  "cannibalization",
  "linking_recs",
  "neuro_check",
  "neuro_session_health",
  "neuro_aggregate",
  "parser_canary",
  "monitoring_aggregate",
  "fanout_probe",
  "evidence_gc",
  "catalog_sync",
  "psl_sync",
  "parser_canary",
  "project_export",
  "project_delete",
  "page_drift_check",
] as const;
export const jobKindSchema = z.enum(JOB_KINDS);
export type JobKind = z.infer<typeof jobKindSchema>;

export const LANES = ["service", "browser"] as const;
export const laneSchema = z.enum(LANES);
export type Lane = z.infer<typeof laneSchema>;

/** Метод сбора: auto резолвится ОДИН раз при постановке run (§6, §28.38). */
export const COLLECTION_METHODS = ["cloud", "browser", "auto"] as const;
export const collectionMethodSchema = z.enum(COLLECTION_METHODS);
export type CollectionMethod = z.infer<typeof collectionMethodSchema>;

export const RESOLVED_METHODS = ["cloud", "browser"] as const;

// Патч v3.8.1 §7.1: 10 движков (9 целевых + qwen legacy; исторические данные в ai_checks).
export const ENGINES = [
  "yandex",
  "alisa",
  "google",
  "gemini",
  "chatgpt",
  "claude",
  "perplexity",
  "deepseek",
  "qwen",
  "gigachat",
] as const;
export const engineSchema = z.enum(ENGINES);
export type Engine = z.infer<typeof engineSchema>;

export const PROMPT_ENGINES = ENGINES;

export const BROWSER_SESSION_PURPOSES = ["wordstat", "serp", "neuro", "render"] as const;
export const browserSessionPurposeSchema = z.enum(BROWSER_SESSION_PURPOSES);
export type BrowserSessionPurpose = z.infer<typeof browserSessionPurposeSchema>;

export const BROWSER_SESSION_STATUSES = [
  "active",
  "expired",
  "captcha",
  "login_required",
  "unknown",
] as const;
export const browserSessionStatusSchema = z.enum(BROWSER_SESSION_STATUSES);

export const CREDENTIAL_PROVIDERS = [
  "yandex_webmaster",
  "yandex_metrika",
  "google_search_console",
  "yandex_cloud_search",
  "yandex_cloud_wordstat",
  "google_psi",
  "opencode",
  "yandex_direct",
  "github",
] as const;
export const credentialProviderSchema = z.enum(CREDENTIAL_PROVIDERS);
export type CredentialProvider = z.infer<typeof credentialProviderSchema>;

export const PROVIDER_BUDGET_KEYS = [
  "yandex_cloud_search",
  "yandex_cloud_wordstat",
  "llm_go",
  "embeddings",
] as const;
export const providerBudgetKeySchema = z.enum(PROVIDER_BUDGET_KEYS);

export const uuidSchema = z.uuid();
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const regionCodeSchema = z.string().min(1).max(32);
export const projectIdSchema = uuidSchema;

/** Кредиты: numeric(12,4), дробные списания (§14). */
export const creditsAmountSchema = z
  .number()
  .finite()
  .min(0)
  .max(1_000_000)
  .refine((value) => Math.round(value * 10_000) === value * 10_000, {
    message: "credits must have at most 4 decimal places",
  });

export const completenessSchema = z.number().min(0).max(1);

export function isRunKind(value: string): value is RunKind {
  return (RUN_KINDS as readonly string[]).includes(value);
}

export function isJobKind(value: string): value is JobKind {
  return (JOB_KINDS as readonly string[]).includes(value);
}
