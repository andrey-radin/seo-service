import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** ТЗ §5.1: пользователи, доступ, интеграции, сессии браузера, аудит. */

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: text("role").notNull().default("user"),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(sql`lower(${t.email})`),
    check("users_role_chk", sql`${t.role} IN ('user', 'admin')`),
    index("users_workspace_idx").on(t.workspaceId),
    uniqueIndex("users_workspace_id_id_uq").on(t.workspaceId, t.id),
  ],
);

/** Таблицы better-auth. Имена/поля соответствуют ожиданиям адаптера. */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("auth_sessions_token_uq").on(t.token), index("auth_sessions_user_idx").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_accounts_user_idx").on(t.userId)],
);

export const authVerifications = pgTable("auth_verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface ProjectSettings {
  region?: string[];
  deviceDefault?: "desktop" | "mobile" | "tablet";
  renderJs?: boolean;
  crawlScope?: Record<string, unknown>;
  crawlLimits?: Record<string, unknown>;
  robotsPolicy?: "respect" | "ignore";
  authCrawlRef?: string;
  evidenceRetentionDays?: number;
  neuroEnabled?: boolean;
  serpMethodDefault?: Record<string, "cloud" | "browser" | "auto">;
}

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    domain: text("domain").notNull(),
    settings: jsonb("settings").$type<ProjectSettings>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("projects_workspace_idx").on(t.workspaceId),
    index("projects_owner_idx").on(t.ownerId),
    uniqueIndex("projects_workspace_domain_uq").on(t.workspaceId, t.domain),
    uniqueIndex("projects_workspace_id_id_uq").on(t.workspaceId, t.id),
  ],
);

export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    provider: text("provider").notNull(),
    kind: text("kind").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    tag: text("tag").notNull(),
    keyVersion: integer("key_version").notNull(),
    status: text("status").notNull().default("unknown"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("credentials_scope_chk", sql`${t.scope} IN ('workspace', 'project')`),
    check("credentials_kind_chk", sql`${t.kind} IN ('oauth', 'static')`),
    check("credentials_status_chk", sql`${t.status} IN ('valid', 'expired', 'revoked', 'unknown')`),
    check(
      "credentials_scope_project_chk",
      sql`(${t.scope} = 'project' AND ${t.projectId} IS NOT NULL) OR (${t.scope} = 'workspace' AND ${t.projectId} IS NULL)`,
    ),
    index("credentials_workspace_idx").on(t.workspaceId),
    index("credentials_project_idx").on(t.projectId),
    uniqueIndex("credentials_workspace_id_id_uq").on(t.workspaceId, t.id),
  ],
);

export const projectIntegrations = pgTable(
  "project_integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    credentialId: uuid("credential_id").references(() => credentials.id, { onDelete: "set null" }),
    webmasterHostId: text("webmaster_host_id"),
    metrikaCounterId: text("metrika_counter_id"),
    gscProperty: text("gsc_property"),
    wordstatRegion: text("wordstat_region"),
    searchApiEnabled: boolean("search_api_enabled").notNull().default(false),
    directAccountId: text("direct_account_id"),
    status: text("status").notNull().default("ok"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("project_integrations_project_uq").on(t.projectId),
    check("project_integrations_status_chk", sql`${t.status} IN ('ok', 'no_rights', 'broken')`),
  ],
);

export const browserSessions = pgTable(
  "browser_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purpose: text("purpose").notNull(),
    engine: text("engine"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    profilePath: text("profile_path").notNull(),
    status: text("status").notNull().default("unknown"),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
    volumeEncrypted: boolean("volume_encrypted").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "browser_sessions_purpose_chk",
      sql`(${t.purpose} = 'neuro' AND ${t.engine} IS NOT NULL)
        OR (${t.purpose} IN ('wordstat', 'serp', 'render') AND ${t.engine} IS NULL)`,
    ),
    check(
      "browser_sessions_status_chk",
      sql`${t.status} IN ('active', 'expired', 'captcha', 'login_required', 'unknown')`,
    ),
    uniqueIndex("browser_sessions_identity_uq").on(
      t.purpose,
      sql`coalesce(${t.engine}, '')`,
      sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    target: text("target").notNull(),
    ip: text("ip"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt), index("audit_log_user_idx").on(t.userId)],
);

export const acceptances = pgTable(
  "acceptances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    version: text("version").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("acceptances_user_kind_version_uq").on(t.userId, t.kind, t.version)],
);

/**
 * §5.1/§8/§26 (F6): машинные ключи REST API v1.
 *
 * `hashed` — только sha256 от секрета; сам секрет показывается один раз при
 * создании и нигде не хранится. `prefix` нужен, чтобы человек узнавал ключ в
 * списке, не раскрывая секрет. `userId` — владелец: блокировка пользователя
 * должна инвалидировать его ключи вместе с сессиями.
 *
 * Колонка `user_id` намеренно nullable: так миграция безопасна для уже
 * существующих строк (их не должно быть, но миграция не имеет права падать).
 * Аутентификация отклоняет ключи без владельца — fail-closed.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull().default(""),
    hashed: text("hashed").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    disabled: boolean("disabled").notNull().default(false),
    /** Лимит запросов в минуту на один ключ. */
    rateLimit: integer("rate_limit").notNull().default(60),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("api_keys_hashed_uq").on(t.hashed),
    index("api_keys_workspace_idx").on(t.workspaceId),
    index("api_keys_user_idx").on(t.userId),
    check("api_keys_rate_limit_chk", sql`${t.rateLimit} >= 1 AND ${t.rateLimit} <= 600`),
  ],
);
