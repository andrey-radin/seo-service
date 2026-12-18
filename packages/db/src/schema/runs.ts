import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects, users, workspaces } from "./auth";

/** ТЗ §5.2: прогоны, джобы, ошибки, evidence, findings, scores, отчёты, пайплайны. */

export const errorClasses = pgTable("error_classes", {
  code: text("code").primaryKey(),
  retryable: boolean("retryable").notNull(),
  userMessageRu: text("user_message_ru").notNull(),
  severity: text("severity").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    toolId: text("tool_id"),
    status: text("status").notNull().default("queued"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    manifest: jsonb("manifest").$type<Record<string, unknown>>().notNull().default({}),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    creditsReserved: numeric("credits_reserved", { precision: 12, scale: 4, mode: "number" })
      .notNull()
      .default(0),
    creditsUsed: numeric("credits_used", { precision: 12, scale: 4, mode: "number" })
      .notNull()
      .default(0),
    initiatedBy: uuid("initiated_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    parentRunId: uuid("parent_run_id"),
    degradations: jsonb("degradations").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("runs_kind_chk", sql`${t.kind} IN ('audit', 'tool', 'pipeline', 'import', 'neuro')`),
    check(
      "runs_status_chk",
      sql`${t.status} IN ('queued', 'running', 'paused', 'done', 'partial', 'failed', 'cancelled')`,
    ),
    index("runs_project_idx").on(t.projectId, t.createdAt),
    index("runs_status_idx").on(t.status),
    index("runs_parent_idx").on(t.parentRunId),
  ],
);

/** Self-FK добавлен отдельной SQL-миграцией (циклическая ссылка drizzle требует AnyPg). */
export const runsParentFkNote = "parent_run_id -> runs(id) ON DELETE SET NULL (см. 0002_constraints.sql)";

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    lane: text("lane").notNull(),
    method: text("method"),
    unitIndex: integer("unit_index"),
    dependsOn: jsonb("depends_on").$type<string[]>(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("queued"),
    cursor: jsonb("cursor").$type<Record<string, unknown>>(),
    deferrals: integer("deferrals").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    completeness: numeric("completeness", { precision: 3, scale: 2, mode: "number" }),
    errorClass: text("error_class").references(() => errorClasses.code, { onDelete: "restrict" }),
    lastError: text("last_error"),
    lastErrorDetail: text("last_error_detail"),
    /** Резерв кредитов за этот unit (для per-unit списания §14). */
    costEstimate: numeric("cost_estimate", { precision: 12, scale: 4, mode: "number" })
      .notNull()
      .default(0),
    /** Durable idempotency fence for terminal credit settlement/refund. */
    creditsSettled: boolean("credits_settled").notNull().default(false),
    /** Экспоненциальный backoff без блокировки слота воркера. */
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("jobs_lane_chk", sql`${t.lane} IN ('service', 'browser')`),
    check("jobs_method_chk", sql`${t.method} IS NULL OR ${t.method} IN ('cloud', 'browser', 'auto')`),
    check(
      "jobs_status_chk",
      sql`${t.status} IN ('queued', 'running', 'paused', 'done', 'failed', 'dead', 'cancelled')`,
    ),
    check(
      "jobs_completeness_chk",
      sql`${t.completeness} IS NULL OR (${t.completeness} >= 0 AND ${t.completeness} <= 1)`,
    ),
    index("jobs_run_status_idx").on(t.runId, t.status),
    index("jobs_claim_idx").on(t.status, t.lane, t.createdAt),
    uniqueIndex("jobs_run_idempotency_uq").on(t.runId, t.idempotencyKey),
  ],
);

export const jobsArchive = pgTable("jobs_archive", {
  id: uuid("id").primaryKey(),
  runId: uuid("run_id"),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  lane: text("lane").notNull(),
  method: text("method"),
  unitIndex: integer("unit_index"),
  dependsOn: jsonb("depends_on").$type<string[]>(),
  idempotencyKey: text("idempotency_key").notNull(),
  status: text("status").notNull(),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  completeness: numeric("completeness", { precision: 3, scale: 2, mode: "number" }),
  errorClass: text("error_class"),
  lastError: text("last_error"),
  lastErrorDetail: text("last_error_detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }).notNull().defaultNow(),
  archivedReason: text("archived_reason"),
});

export const evidenceObjects = pgTable(
  "evidence_objects",
  {
    sha256: text("sha256").primaryKey(),
    kind: text("kind").notNull(),
    size: integer("size").notNull(),
    path: text("path").notNull(),
    redacted: boolean("redacted").notNull().default(true),
    refcount: integer("refcount").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [index("evidence_objects_expires_idx").on(t.expiresAt), index("evidence_objects_kind_idx").on(t.kind)],
);

export const findings = pgTable(
  "findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").notNull(),
    severity: text("severity").notNull(),
    url: text("url"),
    evidenceRefs: jsonb("evidence_refs").$type<string[]>().notNull().default([]),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("findings_run_rule_idx").on(t.runId, t.ruleId),
    index("findings_url_idx").on(t.url),
    check("findings_severity_chk", sql`${t.severity} IN ('info', 'warning', 'critical')`),
  ],
);

export const scores = pgTable(
  "scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    scope: text("scope").notNull(),
    url: text("url"),
    value: numeric("value", { precision: 6, scale: 2, mode: "number" }).notNull(),
    breakdown: jsonb("breakdown").$type<Record<string, unknown>>().notNull().default({}),
    scoringVersion: text("scoring_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "scores_kind_chk",
      sql`${t.kind} IN ('seo', 'geo', 'aeo', 'a11y', 'perf', 'neuro', 'text', 'optimization')`,
    ),
    check("scores_scope_chk", sql`${t.scope} IN ('site', 'page', 'prompt_set')`),
    index("scores_run_kind_idx").on(t.runId, t.kind),
  ],
);

export const llmCache = pgTable(
  "llm_cache",
  {
    keySha256: text("key_sha256").primaryKey(),
    scope: text("scope").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    inputHash: text("input_hash").notNull(),
    output: jsonb("output").$type<unknown>().notNull(),
    cost: numeric("cost", { precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "llm_cache_scope_chk",
      sql`(${t.scope} = 'client' AND ${t.projectId} IS NOT NULL)
        OR (${t.scope} = 'reference' AND ${t.projectId} IS NULL)`,
    ),
    index("llm_cache_project_idx").on(t.projectId),
  ],
);

export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    template: text("template").notNull(),
    format: text("format").notNull(),
    path: text("path"),
    evidenceComplete: boolean("evidence_complete").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("reports_format_chk", sql`${t.format} IN ('docx', 'xlsx', 'csv', 'pdf', 'zip')`)],
);

export const reportEvidenceRefs = pgTable(
  "report_evidence_refs",
  {
    reportId: uuid("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    evidenceSha256: text("evidence_sha256").notNull(),
    section: text("section").notNull(),
    evidenceAvailable: boolean("evidence_available").notNull().default(true),
  },
  (t) => [
    // FK на evidence_objects НЕТ (§28.55): refs переживают GC.
    uniqueIndex("report_evidence_refs_pk").on(t.reportId, t.evidenceSha256, t.section),
    check("report_evidence_refs_section_chk", sql`${t.section} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    index("report_evidence_refs_evidence_idx").on(t.evidenceSha256),
  ],
);

export const pipelines = pgTable("pipelines", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  templateId: text("template_id").notNull(),
  status: text("status").notNull().default("queued"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pipelineSteps = pgTable(
  "pipeline_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => pipelines.id, { onDelete: "cascade" }),
    toolId: text("tool_id").notNull(),
    order: integer("order").notNull(),
    dependsOn: jsonb("depends_on").$type<number[]>().notNull().default([]),
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    outputRef: text("output_ref"),
    status: text("status").notNull().default("queued"),
  },
  (t) => [uniqueIndex("pipeline_steps_order_uq").on(t.pipelineId, t.order)],
);

/**
 * Спека pipeline-formalization: пользовательские декларативные пайплайны.
 * Head + иммутабельные версии spec; run хранит ссылку на версию в frozen plan.
 */
export const customPipelines = pgTable(
  "custom_pipelines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").$type<"active" | "disabled">().notNull().default("active"),
    currentVersion: integer("current_version").notNull().default(0),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("custom_pipelines_status_chk", sql`${t.status} IN ('active','disabled')`),
    index("custom_pipelines_project_idx").on(t.projectId),
  ],
);

export const customPipelineVersions = pgTable(
  "custom_pipeline_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => customPipelines.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("custom_pipeline_versions_uq").on(t.pipelineId, t.version),
    index("custom_pipeline_versions_pipeline_idx").on(t.pipelineId, t.version),
  ],
);

export const skillVersions = pgTable(
  "skill_versions",
  {
    skillId: text("skill_id").notNull(),
    version: text("version").notNull(),
    kind: text("kind").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("skill_versions_pk").on(t.skillId, t.version)],
);
