import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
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
import { runs } from "./runs";

/** ТЗ §5.7: уведомления, кредиты, бюджеты, каталог LLM, регионы, словари, конфиги, share. */

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    severity: text("severity").notNull(),
    titleRu: text("title_ru").notNull(),
    bodyRu: text("body_ru").notNull().default(""),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    actionRequired: boolean("action_required").notNull().default(false),
    dedupKey: text("dedup_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    check("notifications_severity_chk", sql`${t.severity} IN ('info', 'warning', 'critical')`),
    index("notifications_user_read_idx").on(t.userId, t.readAt),
    index("notifications_dedup_idx").on(t.userId, t.dedupKey, t.createdAt),
  ],
);

export const notificationPrefs = pgTable(
  "notification_prefs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    events: jsonb("events").$type<Record<string, boolean>>().notNull().default({}),
  },
  (t) => [uniqueIndex("notification_prefs_pk").on(t.userId, sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`)],
);

export const notificationRules = pgTable(
  "notification_rules",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dedupWindowMinutes: integer("dedup_window_minutes").notNull().default(0),
    severity: text("severity").notNull(),
    actionRequired: boolean("action_required").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
  },
  (t) => [uniqueIndex("notification_rules_pk").on(t.workspaceId, t.kind)],
);

export const credits = pgTable(
  "credits",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    used: numeric("used", { precision: 12, scale: 4, mode: "number" }).notNull().default(0),
    reserved: numeric("reserved", { precision: 12, scale: 4, mode: "number" }).notNull().default(0),
    dailyLimit: numeric("daily_limit", { precision: 12, scale: 4, mode: "number" }).notNull(),
  },
  (t) => [uniqueIndex("credits_pk").on(t.userId, t.date)],
);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    delta: numeric("delta", { precision: 12, scale: 4, mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("credit_ledger_user_idx").on(t.userId, t.createdAt)],
);

export const toolCosts = pgTable("tool_costs", {
  toolId: text("tool_id").primaryKey(),
  creditsPerUnit: numeric("credits_per_unit", { precision: 12, scale: 4, mode: "number" }).notNull(),
  unit: text("unit").notNull().default("unit"),
});

export const providerBudgets = pgTable(
  "provider_budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    period: text("period").notNull(),
    limitAmount: numeric("limit_amount", { precision: 12, scale: 6, mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    usedAmount: numeric("used_amount", { precision: 12, scale: 6, mode: "number" }).notNull().default(0),
    reservedAmount: numeric("reserved_amount", { precision: 12, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
    hardStop: boolean("hard_stop").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "provider_budgets_provider_chk",
      sql`${t.provider} IN ('yandex_cloud_search', 'yandex_cloud_wordstat', 'llm_go', 'embeddings')`,
    ),
    check("provider_budgets_period_chk", sql`${t.period} IN ('daily', 'monthly')`),
    check("provider_budgets_currency_chk", sql`${t.currency} IN ('RUB', 'USD')`),
    uniqueIndex("provider_budgets_scope_uq").on(t.workspaceId, t.provider, t.period),
  ],
);

export const providerUsageLedger = pgTable(
  "provider_usage_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    units: numeric("units", { precision: 12, scale: 4, mode: "number" }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 6, mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    attemptNo: integer("attempt_no").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("provider_usage_ledger_provider_idx").on(t.provider, t.createdAt)],
);

export const llmModels = pgTable(
  "llm_models",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    apiFamily: text("api_family"),
    contextWindow: integer("context_window"),
    capabilities: jsonb("capabilities").$type<Record<string, unknown>>().notNull().default({}),
    pricing: jsonb("pricing").$type<Record<string, unknown>>().notNull().default({}),
    billing: text("billing").notNull(),
    goMonthlyLimit: numeric("go_monthly_limit", { precision: 12, scale: 2, mode: "number" }),
    retentionDays: integer("retention_days"),
    trainsOnData: boolean("trains_on_data").notNull().default(false),
    regionRestrictions: jsonb("region_restrictions").$type<string[]>().notNull().default([]),
    availableVia: text("available_via").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    health: text("health").notNull().default("unknown"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "llm_models_billing_chk",
      sql`${t.billing} IN ('go_included', 'balance', 'free_opencode_only')`,
    ),
    check("llm_models_available_chk", sql`${t.availableVia} IN ('api', 'opencode', 'both')`),
  ],
);

export const llmPolicy = pgTable("llm_policy", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  mode: text("mode").notNull().default("strict"),
  perModelOverrides: jsonb("per_model_overrides").$type<Record<string, unknown>>().notNull().default({}),
  version: integer("version").notNull().default(1),
});

export const llmSettings = pgTable(
  "llm_settings",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    task: text("task").notNull(),
    modelId: text("model_id").notNull().references(() => llmModels.id, { onDelete: "restrict" }),
    fallback: jsonb("fallback").$type<string[]>().notNull().default([]),
  },
  (t) => [uniqueIndex("llm_settings_pk").on(t.workspaceId, t.task)],
);

export const regions = pgTable(
  "regions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    engine: text("engine").notNull(),
    code: text("code").notNull(),
    nameRu: text("name_ru").notNull(),
    parentId: uuid("parent_id"),
    country: text("country"),
  },
  (t) => [
    check("regions_engine_chk", sql`${t.engine} IN ('yandex', 'google')`),
    uniqueIndex("regions_engine_code_uq").on(t.engine, t.code),
  ],
);

export const dictionaries = pgTable(
  "dictionaries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    version: text("version").notNull(),
    entries: jsonb("entries").$type<unknown>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "dictionaries_kind_chk",
      sql`${t.kind} IN ('intent_markers', 'commercial_signals', 'stopwords', 'ai_bots', 'aggregator_domains', 'topvisor_column_synonyms')`,
    ),
    uniqueIndex("dictionaries_kind_version_uq").on(t.kind, t.version),
  ],
);

export const scoringConfig = pgTable("scoring_config", {
  version: text("version").primaryKey(),
  penalties: jsonb("penalties").$type<Record<string, unknown>>().notNull().default({}),
  aeoWeights: jsonb("aeo_weights").$type<Record<string, number>>().notNull().default({}),
  geoWeights: jsonb("geo_weights").$type<Record<string, number>>().notNull().default({}),
  neuroWeights: jsonb("neuro_weights").$type<Record<string, number>>().notNull().default({}),
  thresholds: jsonb("thresholds").$type<Record<string, number>>().notNull().default({}),
  ruleImpact: jsonb("rule_impact").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const configVersions = pgTable(
  "config_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    version: text("version").notNull(),
    contentHash: text("content_hash").notNull(),
    activeFrom: timestamp("active_from", { withTimezone: true }).notNull().defaultNow(),
    activeTo: timestamp("active_to", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    notes: text("notes"),
  },
  (t) => [
    check(
      "config_versions_kind_chk",
      sql`${t.kind} IN ('scoring', 'ruleset', 'dictionaries', 'url_norm', 'serp_parsers', 'neuro_parsers', 'prompts')`,
    ),
    uniqueIndex("config_versions_kind_version_uq").on(t.kind, t.version),
  ],
);

export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    allowDownload: boolean("allow_download").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    viewCount: integer("view_count").notNull().default(0),
    lastViewAt: timestamp("last_view_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "share_links_target_chk",
      sql`${t.targetType} IN ('report', 'snapshot', 'neuro_report')`,
    ),
    uniqueIndex("share_links_token_uq").on(t.tokenHash),
  ],
);

export const shareLinkViews = pgTable("share_link_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  linkId: uuid("link_id")
    .notNull()
    .references(() => shareLinks.id, { onDelete: "cascade" }),
  ip: text("ip"),
  ua: text("ua"),
  viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Общий fixed-window счётчик лимитов (§26): переживает несколько web-инстансов.
 * Ключ — sha256-префикс (без секретов и PII), данные только служебные.
 */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    key: text("key").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("rate_limit_counters_expires_idx").on(t.expiresAt)],
);

/**
 * Heartbeat процессов (§23.4): /readyz показывает, что worker-ы живы.
 * Одна строка на процесс, обновляется раз в WORKER_HEARTBEAT_MS.
 */
export const workerHeartbeats = pgTable(
  "worker_heartbeats",
  {
    workerId: text("worker_id").primaryKey(),
    lane: text("lane").notNull(),
    version: text("version").notNull().default("0.0.0"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    check("worker_heartbeats_lane_chk", sql`${t.lane} IN ('service', 'browser')`),
    index("worker_heartbeats_seen_idx").on(t.lastSeenAt),
  ],
);
