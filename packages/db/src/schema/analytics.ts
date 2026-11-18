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
import { projects, users } from "./auth";
import { runs } from "./runs";

/** ТЗ §5.5: трафик, Вебмастер, индексация, факты о домене, TO DO, события, снапшоты. */

export const trafficDaily = pgTable(
  "traffic_daily",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    source: text("source").notNull(),
    channel: text("channel").notNull().default("all"),
    sessions: integer("sessions").notNull().default(0),
    users: integer("users").notNull().default(0),
    bounceRate: numeric("bounce_rate", { precision: 5, scale: 2, mode: "number" }),
    avgDuration: integer("avg_duration"),
    depth: numeric("depth", { precision: 6, scale: 2, mode: "number" }),
    goals: jsonb("goals").$type<Record<string, number>>().notNull().default({}),
  },
  (t) => [
    check("traffic_daily_source_chk", sql`${t.source} IN ('metrika', 'gsc')`),
    uniqueIndex("traffic_daily_uq").on(t.projectId, t.date, t.source, t.channel),
  ],
);

export const webmasterDaily = pgTable(
  "webmaster_daily",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    impressions: integer("impressions").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    ctr: numeric("ctr", { precision: 5, scale: 2, mode: "number" }),
    avgPosition: numeric("avg_position", { precision: 6, scale: 2, mode: "number" }),
    indexedPages: integer("indexed_pages"),
    crawlErrors: jsonb("crawl_errors").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex("webmaster_daily_uq").on(t.projectId, t.date)],
);

export const indexChecks = pgTable(
  "index_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    source: text("source").notNull(),
    status: text("status").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    evidenceRef: text("evidence_ref"),
  },
  (t) => [
    check(
      "index_checks_source_chk",
      sql`${t.source} IN ('gsc_inspection', 'webmaster', 'serp_site')`,
    ),
    check("index_checks_status_chk", sql`${t.status} IN ('indexed', 'not_indexed', 'unknown')`),
    index("index_checks_project_url_idx").on(t.projectId, t.url, t.checkedAt),
  ],
);

export const domainFacts = pgTable("domain_facts", {
  domain: text("domain").primaryKey(),
  iks: integer("iks"),
  iksCheckedAt: timestamp("iks_checked_at", { withTimezone: true }),
  ssl: boolean("ssl"),
  whoisCreated: timestamp("whois_created", { withTimezone: true }),
  firstIndexedHint: timestamp("first_indexed_hint", { withTimezone: true }),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subdomainsCache = pgTable(
  "subdomains_cache",
  {
    domain: text("domain").notNull(),
    subdomain: text("subdomain").notNull(),
    source: text("source").notNull(),
    resolved: boolean("resolved"),
    indexed: boolean("indexed"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("subdomains_cache_pk").on(t.domain, t.subdomain)],
);

export const mirrorsCache = pgTable("mirrors_cache", {
  domain: text("domain").primaryKey(),
  variants: jsonb("variants").$type<unknown[]>().notNull().default([]),
  mainMirror: text("main_mirror"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

export const filterChecks = pgTable(
  "filter_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    url: text("url"),
    signals: jsonb("signals").$type<Record<string, unknown>>().notNull().default({}),
    verdict: text("verdict").notNull(),
    confidence: numeric("confidence", { precision: 5, scale: 2, mode: "number" }).notNull(),
    baseline: jsonb("baseline").$type<Record<string, unknown>>().notNull().default({}),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("filter_checks_project_idx").on(t.projectId, t.checkedAt)],
);

export const todoTasks = pgTable(
  "todo_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskKey: text("task_key").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceRef: text("source_ref"),
    ruleId: text("rule_id"),
    scope: text("scope").notNull(),
    scopeRef: text("scope_ref"),
    titleRu: text("title_ru").notNull(),
    impact: numeric("impact", { precision: 5, scale: 2, mode: "number" }).notNull(),
    effort: numeric("effort", { precision: 5, scale: 2, mode: "number" }).notNull(),
    priority: numeric("priority", { precision: 6, scale: 2, mode: "number" }).notNull(),
    affected: jsonb("affected").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("open"),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    dueDate: date("due_date"),
    firstSeenRun: uuid("first_seen_run").references(() => runs.id, { onDelete: "set null" }),
    lastSeenRun: uuid("last_seen_run").references(() => runs.id, { onDelete: "set null" }),
    resolvedRun: uuid("resolved_run").references(() => runs.id, { onDelete: "set null" }),
    ignoreReason: text("ignore_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "todo_tasks_status_chk",
      sql`${t.status} IN ('open', 'in_progress', 'done', 'ignored', 'resolved_auto')`,
    ),
    check("todo_tasks_scope_chk", sql`${t.scope} IN ('site', 'url_group', 'page')`),
    uniqueIndex("todo_tasks_project_key_uq").on(t.projectId, t.taskKey),
    index("todo_tasks_project_status_idx").on(t.projectId, t.status, t.priority),
  ],
);

export const projectEvents = pgTable(
  "project_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    title: text("title").notNull(),
    kind: text("kind").notNull(),
    description: text("description"),
    urlGroupId: uuid("url_group_id"),
  },
  (t) => [
    check(
      "project_events_kind_chk",
      sql`${t.kind} IN ('edit', 'release', 'campaign', 'external', 'todo_done')`,
    ),
    index("project_events_project_date_idx").on(t.projectId, t.date),
  ],
);

export const projectSnapshots = pgTable(
  "project_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("project_snapshots_kind_chk", sql`${t.kind} IN ('manual', 'scheduled', 'update')`),
    index("project_snapshots_project_date_idx").on(t.projectId, t.date),
  ],
);
