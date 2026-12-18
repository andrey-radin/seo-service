import { sql } from "drizzle-orm";
import type { ScheduleKind } from "@seo/shared";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { credentials, projects, users, workspaces } from "./auth";
import { runs } from "./runs";

/** Content lifecycle (§seo-mashina integration): immutable versions and release audit. */

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").notNull(),
    kind: text("kind").notNull().default("article"),
    language: text("language").notNull().default("ru"),
    slug: text("slug").notNull(),
    primaryUrl: text("primary_url"),
    ownerId: uuid("owner_id").notNull(),
    status: text("status").notNull().default("planned"),
    revision: integer("revision").notNull().default(0),
    draftVersionId: uuid("draft_version_id"),
    liveVersionId: uuid("live_version_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_items_kind_chk", sql`${t.kind} = 'article'`),
    check("content_items_slug_chk", sql`${t.slug} ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'`),
    check(
      "content_items_status_chk",
      sql`${t.status} IN ('planned','reserved','briefed','drafting','draft','fact_check','review','approved','publishing','published','blocked','rejected','failed','archived','rolled_back')`,
    ),
    check("content_items_revision_chk", sql`${t.revision} >= 0`),
    uniqueIndex("content_items_project_slug_uq").on(t.projectId, t.slug),
    index("content_items_workspace_project_idx").on(t.workspaceId, t.projectId, t.updatedAt),
    index("content_items_owner_status_idx").on(t.ownerId, t.status),
    uniqueIndex("content_items_workspace_id_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "content_items_project_tenant_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_items_owner_tenant_fk",
      columns: [t.workspaceId, t.ownerId],
      foreignColumns: [users.workspaceId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_items_draft_version_item_fk",
      columns: [t.workspaceId, t.id, t.draftVersionId],
      // Defer the cyclic table lookup until Drizzle resolves the FK metadata.
      get foreignColumns(): [AnyPgColumn<{ tableName: "content_versions" }>, AnyPgColumn<{ tableName: "content_versions" }>, AnyPgColumn<{ tableName: "content_versions" }>] {
        return [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id];
      },
    }).onDelete("restrict"),
    foreignKey({
      name: "content_items_live_version_item_fk",
      columns: [t.workspaceId, t.id, t.liveVersionId],
      get foreignColumns(): [AnyPgColumn<{ tableName: "content_versions" }>, AnyPgColumn<{ tableName: "content_versions" }>, AnyPgColumn<{ tableName: "content_versions" }>] {
        return [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id];
      },
    }).onDelete("restrict"),
  ],
);

export const contentVersions = pgTable(
  "content_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    versionNo: integer("version_no").notNull(),
    stage: text("stage").notNull(),
    content: jsonb("content").$type<unknown>().notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    contentHash: text("content_hash").notNull(),
    schemaVersion: text("schema_version").notNull(),
    promptVersion: text("prompt_version"),
    model: text("model"),
    parentVersionId: uuid("parent_version_id"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_versions_stage_chk", sql`${t.stage} IN ('plan','brief','draft','fact_checked')`),
    check("content_versions_no_chk", sql`${t.versionNo} >= 1`),
    check("content_versions_hash_chk", sql`${t.contentHash} ~ '^[a-f0-9]{64}$'`),
    uniqueIndex("content_versions_item_no_uq").on(t.itemId, t.versionNo),
    index("content_versions_workspace_item_idx").on(t.workspaceId, t.itemId, t.versionNo),
    uniqueIndex("content_versions_workspace_id_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("content_versions_workspace_item_id_uq").on(t.workspaceId, t.itemId, t.id),
    foreignKey({
      name: "content_versions_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_versions_creator_tenant_fk",
      columns: [t.workspaceId, t.createdBy],
      foreignColumns: [users.workspaceId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_versions_parent_item_fk",
      columns: [t.workspaceId, t.itemId, t.parentVersionId],
      foreignColumns: [t.workspaceId, t.itemId, t.id],
    }).onDelete("restrict"),
  ],
);

export const contentSources = pgTable(
  "content_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    externalRef: text("external_ref").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    excerpt: text("excerpt").notNull(),
    publishedAt: date("published_at"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verificationStatus: text("verification_status").notNull().default("unverified"),
    evidenceSha256: text("evidence_sha256"),
    license: text("license"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "content_sources_verification_chk",
      sql`${t.verificationStatus} IN ('unverified','verified','failed')`,
    ),
    uniqueIndex("content_sources_item_ref_uq").on(t.itemId, t.externalRef),
    index("content_sources_workspace_item_idx").on(t.workspaceId, t.itemId),
    foreignKey({
      name: "content_sources_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
  ],
);

export const contentFacts = pgTable(
  "content_facts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    versionId: uuid("version_id").notNull(),
    claim: text("claim").notNull(),
    sourceIds: jsonb("source_ids").$type<string[]>().notNull().default([]),
    status: text("status").notNull(),
    evidenceRefs: jsonb("evidence_refs").$type<string[]>().notNull().default([]),
    detail: text("detail"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_facts_status_chk", sql`${t.status} IN ('supported','unsupported','unverified','stale')`),
    uniqueIndex("content_facts_version_claim_uq").on(t.versionId, t.claim),
    index("content_facts_workspace_item_idx").on(t.workspaceId, t.itemId),
    foreignKey({
      name: "content_facts_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_facts_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
  ],
);

export const contentKeywordClaims = pgTable(
  "content_keyword_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    versionId: uuid("version_id").notNull(),
    phrase: text("phrase").notNull(),
    required: boolean("required").notNull().default(true),
    present: boolean("present").notNull().default(false),
    occurrences: integer("occurrences").notNull().default(0),
  },
  (t) => [
    check("content_keyword_claims_occurrences_chk", sql`${t.occurrences} >= 0`),
    uniqueIndex("content_keyword_claims_version_phrase_uq").on(t.versionId, t.phrase),
    foreignKey({
      name: "content_keyword_claims_version_tenant_fk",
      columns: [t.workspaceId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.id],
    }).onDelete("cascade"),
  ],
);

export const contentReviews = pgTable(
  "content_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    versionId: uuid("version_id").notNull(),
    reviewerId: uuid("reviewer_id").notNull(),
    decision: text("decision").notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_reviews_decision_chk", sql`${t.decision} IN ('approve','reject','request_changes')`),
    index("content_reviews_workspace_item_idx").on(t.workspaceId, t.itemId, t.createdAt),
    foreignKey({
      name: "content_reviews_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_reviews_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_reviews_reviewer_tenant_fk",
      columns: [t.workspaceId, t.reviewerId],
      foreignColumns: [users.workspaceId, users.id],
    }).onDelete("restrict"),
  ],
);

export const contentGateResults = pgTable(
  "content_gate_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    versionId: uuid("version_id").notNull(),
    gateId: text("gate_id").notNull(),
    status: text("status").notNull(),
    blocking: boolean("blocking").notNull(),
    evaluatorVersion: text("evaluator_version").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    evidenceRefs: jsonb("evidence_refs").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_gate_results_status_chk", sql`${t.status} IN ('pass','fail','warn','skip','error')`),
    uniqueIndex("content_gate_results_version_gate_uq").on(t.versionId, t.gateId),
    index("content_gate_results_workspace_item_idx").on(t.workspaceId, t.itemId),
    foreignKey({
      name: "content_gate_results_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_gate_results_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
  ],
);

export const publicationTargets = pgTable(
  "publication_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    adapter: text("adapter").notNull().default("github_pr"),
    repository: text("repository").notNull(),
    baseBranch: text("base_branch").notNull().default("main"),
    contentPath: text("content_path").notNull().default("content/articles"),
    liveUrl: text("live_url").notNull(),
    credentialId: uuid("credential_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("publication_targets_adapter_chk", sql`${t.adapter} = 'github_pr'`),
    check("publication_targets_repo_chk", sql`${t.repository} ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'`),
    check("publication_targets_path_chk", sql`${t.contentPath} !~ '(^/|(^|/)\\.\\.(/|$))'`),
    uniqueIndex("publication_targets_project_repo_path_uq").on(t.projectId, t.repository, t.contentPath),
    index("publication_targets_workspace_project_idx").on(t.workspaceId, t.projectId),
    uniqueIndex("publication_targets_workspace_id_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "publication_targets_project_tenant_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publication_targets_credential_tenant_fk",
      columns: [t.workspaceId, t.credentialId],
      foreignColumns: [credentials.workspaceId, credentials.id],
    }).onDelete("restrict"),
  ],
);

/** Immutable rendered release input, persisted before the first external provider call. */
export interface PublicationReleaseArtifact {
  schemaVersion: 1;
  operation: "publish" | "rollback";
  itemId: string;
  versionId: string;
  targetId: string;
  contentPath: string;
  filePath: string;
  repository: string;
  baseBranch: string;
  targetLiveUrl: string;
  canonicalUrl: string;
  contentHash: string;
  mdxSha256: string;
  publishedAt: string;
  mdx: string;
}

export const publications = pgTable(
  "publications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    targetId: uuid("target_id").notNull(),
    versionId: uuid("version_id").notNull(),
    operation: text("operation").notNull().default("publish"),
    status: text("status").notNull().default("planned"),
    branch: text("branch"),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    commitSha: text("commit_sha"),
    liveVerifiedAt: timestamp("live_verified_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestedBy: uuid("requested_by").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    releaseArtifact: jsonb("release_artifact").$type<PublicationReleaseArtifact>(),
  },
  (t) => [
    check("publications_operation_chk", sql`${t.operation} IN ('publish','rollback')`),
    check(
      "publications_status_chk",
      sql`${t.status} IN ('planned','publishing','pr_open','verifying','published','failed','rolled_back')`,
    ),
    uniqueIndex("publications_workspace_idempotency_uq").on(t.workspaceId, t.idempotencyKey),
    uniqueIndex("publications_version_target_operation_uq").on(t.versionId, t.targetId, t.operation),
    index("publications_workspace_item_idx").on(t.workspaceId, t.itemId, t.createdAt),
    uniqueIndex("publications_workspace_id_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "publications_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publications_target_tenant_fk",
      columns: [t.workspaceId, t.targetId],
      foreignColumns: [publicationTargets.workspaceId, publicationTargets.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publications_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publications_requester_tenant_fk",
      columns: [t.workspaceId, t.requestedBy],
      foreignColumns: [users.workspaceId, users.id],
    }).onDelete("restrict"),
  ],
);

export const publicationAttempts = pgTable(
  "publication_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    publicationId: uuid("publication_id").notNull(),
    attemptNo: integer("attempt_no").notNull(),
    status: text("status").notNull(),
    request: jsonb("request").$type<Record<string, unknown>>().notNull().default({}),
    response: jsonb("response").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    check("publication_attempts_status_chk", sql`${t.status} IN ('started','succeeded','failed')`),
    uniqueIndex("publication_attempts_publication_no_uq").on(t.publicationId, t.attemptNo),
    foreignKey({
      name: "publication_attempts_publication_tenant_fk",
      columns: [t.workspaceId, t.publicationId],
      foreignColumns: [publications.workspaceId, publications.id],
    }).onDelete("cascade"),
  ],
);

export const contentAssets = pgTable(
  "content_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    versionId: uuid("version_id"),
    kind: text("kind").notNull(),
    path: text("path").notNull(),
    url: text("url"),
    alt: text("alt"),
    license: text("license"),
    mimeType: text("mime_type"),
    width: integer("width"),
    height: integer("height"),
    status: text("status").notNull().default("missing"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_assets_kind_chk", sql`${t.kind} IN ('cover','inline')`),
    check("content_assets_status_chk", sql`${t.status} IN ('ready','missing','invalid')`),
    index("content_assets_workspace_item_idx").on(t.workspaceId, t.itemId),
    foreignKey({
      name: "content_assets_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_assets_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.versionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
  ],
);

export const contentSchedules = pgTable(
  "content_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").notNull(),
    itemId: uuid("item_id"),
    kind: text("kind").$type<ScheduleKind>().notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    cron: text("cron").notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    status: text("status").$type<"active" | "paused" | "disabled">().notNull().default("active"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_schedules_kind_chk", sql`${t.kind} IN ('content_produce','content_release','monitoring','neuro_monitoring','digest_weekly')`),
    check("content_schedules_status_chk", sql`${t.status} IN ('active','paused','disabled')`),
    index("content_schedules_due_idx").on(t.status, t.nextRunAt),
    uniqueIndex("content_schedules_workspace_id_id_uq").on(t.workspaceId, t.id),
    foreignKey({
      name: "content_schedules_project_tenant_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_schedules_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_schedules_creator_tenant_fk",
      columns: [t.workspaceId, t.createdBy],
      foreignColumns: [users.workspaceId, users.id],
    }).onDelete("restrict"),
  ],
);

export const scheduleOccurrences = pgTable(
  "schedule_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    scheduleId: uuid("schedule_id").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("planned"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    idempotencyKey: text("idempotency_key").notNull(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("schedule_occurrences_status_chk", sql`${t.status} IN ('planned','enqueued','done','failed')`),
    uniqueIndex("schedule_occurrences_idempotency_uq").on(t.scheduleId, t.idempotencyKey),
    index("schedule_occurrences_due_idx").on(t.status, t.scheduledAt),
    foreignKey({
      name: "schedule_occurrences_schedule_tenant_fk",
      columns: [t.workspaceId, t.scheduleId],
      foreignColumns: [contentSchedules.workspaceId, contentSchedules.id],
    }).onDelete("cascade"),
  ],
);

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<"pending" | "processing" | "sent" | "failed">().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("notification_outbox_status_chk", sql`${t.status} IN ('pending','processing','sent','failed')`),
    uniqueIndex("notification_outbox_dedupe_uq").on(t.workspaceId, t.dedupeKey),
    index("notification_outbox_due_idx").on(t.status, t.availableAt),
  ],
);

export const strategyRecommendations = pgTable(
  "strategy_recommendations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").notNull(),
    itemId: uuid("item_id"),
    type: text("type").notNull(),
    priority: integer("priority").notNull().default(2),
    title: text("title").notNull(),
    rationale: text("rationale").notNull(),
    evidenceRefs: jsonb("evidence_refs").$type<string[]>().notNull().default([]),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("open"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("strategy_recommendations_priority_chk", sql`${t.priority} BETWEEN 1 AND 3`),
    check("strategy_recommendations_status_chk", sql`${t.status} IN ('open','accepted','dismissed','done')`),
    index("strategy_recommendations_workspace_project_idx").on(t.workspaceId, t.projectId, t.status),
    index("strategy_recommendations_expiry_idx").on(t.workspaceId, t.projectId, t.status, t.expiresAt),
    foreignKey({
      name: "strategy_recommendations_project_tenant_fk",
      columns: [t.workspaceId, t.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "strategy_recommendations_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("set null"),
  ],
);

export const contentRefreshEvents = pgTable(
  "content_refresh_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
    itemId: uuid("item_id").notNull(),
    fromVersionId: uuid("from_version_id"),
    toVersionId: uuid("to_version_id"),
    reason: text("reason").notNull(),
    trigger: text("trigger").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("content_refresh_events_trigger_chk", sql`${t.trigger} IN ('manual','decay','cannibalization','broken_facts','schedule')`),
    index("content_refresh_events_workspace_item_idx").on(t.workspaceId, t.itemId, t.createdAt),
    foreignKey({
      name: "content_refresh_events_item_tenant_fk",
      columns: [t.workspaceId, t.itemId],
      foreignColumns: [contentItems.workspaceId, contentItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_refresh_events_from_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.fromVersionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "content_refresh_events_to_version_item_fk",
      columns: [t.workspaceId, t.itemId, t.toVersionId],
      foreignColumns: [contentVersions.workspaceId, contentVersions.itemId, contentVersions.id],
    }).onDelete("restrict"),
  ],
);
