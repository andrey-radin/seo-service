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

/** ТЗ §5.4: семантика, частоты, выдача, позиции, импорт, конкуренты. */

export const keywordSets = pgTable(
  "keyword_sets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    source: text("source").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "keyword_sets_source_chk",
      sql`${t.source} IN ('manual', 'import', 'suggest', 'wordstat', 'webmaster', 'gsc', 'competitor')`,
    ),
    index("keyword_sets_project_idx").on(t.projectId),
  ],
);

export const keywords = pgTable(
  "keywords",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    setId: uuid("set_id")
      .notNull()
      .references(() => keywordSets.id, { onDelete: "cascade" }),
    phrase: text("phrase").notNull(),
    lemmaKey: text("lemma_key"),
    region: text("region"),
    engine: text("engine"),
    deviceDefault: text("device_default"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("keywords_set_phrase_region_engine_uq").on(
      t.setId,
      sql`md5(lower(${t.phrase}))`,
      sql`coalesce(${t.region}, '')`,
      sql`coalesce(${t.engine}, '')`,
    ),
    index("keywords_lemma_idx").on(t.lemmaKey),
  ],
);

export const urlGroups = pgTable(
  "url_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    urls: jsonb("urls").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("url_groups_project_name_uq").on(t.projectId, t.name)],
);

export const keywordTargets = pgTable(
  "keyword_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keywordId: uuid("keyword_id")
      .notNull()
      .references(() => keywords.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    urlGroupId: uuid("url_group_id").references(() => urlGroups.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("keyword_targets_keyword_url_uq").on(t.keywordId, t.url)],
);

/** Глобальный кэш частот: project_id обнуляется, происхождение сохраняется (ТЗ §5.8 триггер 4). */
export const wordstatResults = pgTable(
  "wordstat_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keywordId: uuid("keyword_id").references(() => keywords.id, { onDelete: "set null" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    originProjectRef: uuid("origin_project_ref"),
    phrase: text("phrase").notNull(),
    region: text("region").notNull(),
    freqType: text("freq_type").notNull(),
    shows: integer("shows").notNull(),
    source: text("source").notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    evidenceRef: text("evidence_ref"),
  },
  (t) => [
    check(
      "wordstat_freq_type_chk",
      sql`${t.freqType} IN ('base', 'phrase', 'exact', 'source_unspecified')`,
    ),
    check("wordstat_source_chk", sql`${t.source} IN ('cloud', 'agent', 'topvisor', 'direct')`),
    index("wordstat_phrase_region_idx").on(t.phrase, t.region, t.freqType),
  ],
);

export const suggestCache = pgTable(
  "suggest_cache",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    query: text("query").notNull(),
    engine: text("engine").notNull(),
    region: text("region").notNull(),
    suggestions: jsonb("suggestions").$type<string[]>().notNull().default([]),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    originProjectRef: uuid("origin_project_ref"),
  },
  (t) => [uniqueIndex("suggest_cache_query_uq").on(t.query, t.engine, t.region)],
);

export const serpCache = pgTable(
  "serp_cache",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    engine: text("engine").notNull(),
    query: text("query").notNull(),
    region: text("region").notNull(),
    device: text("device").notNull(),
    method: text("method").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    evidenceRef: text("evidence_ref"),
    organicResults: jsonb("organic_results").$type<unknown[]>().notNull().default([]),
    serpFeatures: jsonb("serp_features").$type<Record<string, unknown>>().notNull().default({}),
    provider: text("provider").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    originProjectRef: uuid("origin_project_ref"),
  },
  (t) => [
    check("serp_cache_method_chk", sql`${t.method} IN ('cloud', 'browser')`),
    check("serp_cache_device_chk", sql`${t.device} IN ('desktop', 'mobile', 'tablet')`),
    index("serp_cache_lookup_idx").on(t.engine, t.query, t.region, t.device, t.method),
  ],
);

export const positions = pgTable(
  "positions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keywordId: uuid("keyword_id")
      .notNull()
      .references(() => keywords.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    region: text("region").notNull(),
    device: text("device").notNull(),
    engine: text("engine").notNull(),
    organicPosition: integer("organic_position"),
    rankingUrl: text("ranking_url"),
    ourUrls: jsonb("our_urls").$type<string[]>().notNull().default([]),
    serpFeatures: jsonb("serp_features").$type<Record<string, unknown>>().notNull().default({}),
    source: text("source").notNull(),
    sourceRef: text("source_ref"),
    status: text("status").notNull(),
    depthChecked: integer("depth_checked"),
    isCanonical: boolean("is_canonical").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("positions_source_chk", sql`${t.source} IN ('topvisor', 'serp', 'manual')`),
    check("positions_status_chk", sql`${t.status} IN ('found', 'not_found', 'unavailable')`),
    check("positions_device_chk", sql`${t.device} IN ('desktop', 'mobile', 'tablet')`),
    check(
      "positions_position_chk",
      sql`(${t.status} = 'found' AND ${t.organicPosition} IS NOT NULL AND ${t.organicPosition} >= 1)
        OR (${t.status} <> 'found' AND ${t.organicPosition} IS NULL)`,
    ),
    uniqueIndex("positions_canonical_uq")
      .on(t.keywordId, t.date, t.region, t.device, t.engine)
      .where(sql`${t.isCanonical}`),
    index("positions_lookup_idx").on(t.keywordId, t.date, t.region, t.device, t.engine),
  ],
);

export const competitorPositions = pgTable(
  "competitor_positions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keywordId: uuid("keyword_id")
      .notNull()
      .references(() => keywords.id, { onDelete: "cascade" }),
    competitorDomain: text("competitor_domain").notNull(),
    date: date("date").notNull(),
    region: text("region").notNull(),
    device: text("device").notNull(),
    engine: text("engine").notNull(),
    position: integer("position").notNull(),
    url: text("url"),
    source: text("source").notNull(),
    sourceRef: text("source_ref"),
  },
  (t) => [
    check("competitor_positions_source_chk", sql`${t.source} IN ('topvisor', 'serp')`),
    index("competitor_positions_keyword_idx").on(t.keywordId, t.competitorDomain, t.date),
  ],
);

export const importFiles = pgTable(
  "import_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    originalName: text("original_name").notNull(),
    evidenceRef: text("evidence_ref"),
    encoding: text("encoding"),
    delimiter: text("delimiter"),
    rowsTotal: integer("rows_total").notNull().default(0),
    rowsOk: integer("rows_ok").notNull().default(0),
    rowsError: integer("rows_error").notNull().default(0),
    mappingId: uuid("mapping_id"),
    status: text("status").notNull().default("uploaded"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("import_files_kind_chk", sql`${t.kind} IN ('topvisor', 'keywords', 'urls', 'generic')`),
    index("import_files_project_idx").on(t.projectId, t.createdAt),
  ],
);

export const importMappings = pgTable(
  "import_mappings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    mapping: jsonb("mapping").$type<Record<string, string>>().notNull(),
    presets: jsonb("presets").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("import_mappings_scope_name_uq").on(t.kind, sql`coalesce(${t.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.name)],
);

export const importErrors = pgTable("import_errors", {
  id: uuid("id").primaryKey().defaultRandom(),
  importFileId: uuid("import_file_id")
    .notNull()
    .references(() => importFiles.id, { onDelete: "cascade" }),
  row: integer("row").notNull(),
  field: text("field"),
  reason: text("reason").notNull(),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
});

export const clusters = pgTable(
  "clusters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    setId: uuid("set_id").references(() => keywordSets.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    threshold: integer("threshold"),
    region: text("region"),
    engine: text("engine"),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("clusters_method_chk", sql`${t.method} IN ('soft', 'hard', 'lemma', 'mask')`),
    check("clusters_status_chk", sql`${t.status} IN ('complete', 'partial')`),
    index("clusters_project_idx").on(t.projectId),
  ],
);

export const clusterItems = pgTable(
  "cluster_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clusterId: uuid("cluster_id")
      .notNull()
      .references(() => clusters.id, { onDelete: "cascade" }),
    keywordId: uuid("keyword_id")
      .notNull()
      .references(() => keywords.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
  },
  (t) => [check("cluster_items_status_chk", sql`${t.status} IN ('clustered', 'unclustered')`)],
);

export const queryMetrics = pgTable(
  "query_metrics",
  {
    keywordId: uuid("keyword_id")
      .notNull()
      .references(() => keywords.id, { onDelete: "cascade" }),
    region: text("region").notNull(),
    intent: text("intent"),
    geoDependence: numeric("geo_dependence", { precision: 4, scale: 3, mode: "number" }),
    localization: text("localization"),
    commerciality: numeric("commerciality", { precision: 5, scale: 2, mode: "number" }),
    competition: numeric("competition", { precision: 5, scale: 2, mode: "number" }),
    themeWords: jsonb("theme_words").$type<string[]>().notNull().default([]),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("query_metrics_pk").on(t.keywordId, t.region)],
);

export const competitorCandidates = pgTable(
  "competitor_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    source: text("source").notNull(),
    queriesSeen: integer("queries_seen").notNull().default(0),
    top3Count: integer("top3_count").notNull().default(0),
    top10Count: integer("top10_count").notNull().default(0),
    top50Count: integer("top50_count").notNull().default(0),
    weightedVisibility: numeric("weighted_visibility", { precision: 12, scale: 4, mode: "number" }),
    sov: numeric("sov", { precision: 6, scale: 4, mode: "number" }),
    closeness: numeric("closeness", { precision: 6, scale: 4, mode: "number" }),
    coVisibility: numeric("co_visibility", { precision: 6, scale: 4, mode: "number" }),
    siteType: text("site_type"),
    directCompetitor: boolean("direct_competitor").notNull().default(false),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("candidate"),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "competitor_candidates_source_chk",
      sql`${t.source} IN ('manual', 'serp_discovery', 'real_queries', 'topvisor', 'seed_crawl')`,
    ),
    check("competitor_candidates_status_chk", sql`${t.status} IN ('candidate', 'tracked', 'ignored')`),
    uniqueIndex("competitor_candidates_project_domain_uq").on(t.projectId, t.domain),
  ],
);

export const projectCompetitors = pgTable(
  "project_competitors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    name: text("name"),
    siteType: text("site_type"),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("project_competitors_project_domain_uq").on(t.projectId, t.domain)],
);

export const competitorSnapshots = pgTable(
  "competitor_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    region: text("region"),
    device: text("device"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    trackedSetHash: text("tracked_set_hash"),
  },
  (t) => [index("competitor_snapshots_tracked_hash_idx").on(t.projectId, t.trackedSetHash)],
);
