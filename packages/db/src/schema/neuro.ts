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
import { projects } from "./auth";
import { runs } from "./runs";

/** ТЗ §5.6: нейро-видимость. Только накопленная база проверок, без симуляции. */

export const neuroPromptSets = pgTable("neuro_prompt_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  brand: text("brand").notNull(),
  domain: text("domain").notNull(),
  competitors: jsonb("competitors").$type<string[]>().notNull().default([]),
  region: text("region"),
  language: text("language").notNull().default("ru"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const neuroPrompts = pgTable(
  "neuro_prompts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    setId: uuid("set_id")
      .notNull()
      .references(() => neuroPromptSets.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    /** Патч v3.8.1 §1: имя интента («выбор котла», «цены», …). */
    intentName: text("intent_name"),
    /** Дополнительные формулировки того же интента; text — главная вариация. */
    variations: jsonb("variations").$type<string[]>().notNull().default([]),
    intentTag: text("intent_tag"),
    priority: integer("priority").notNull().default(0),
    /** active|paused: пауза исключает промпт из проверок, история сохраняется. */
    status: text("status").notNull().default("active"),
  },
  (t) => [
    index("neuro_prompts_set_idx").on(t.setId, t.priority),
    check("neuro_prompts_status_chk", sql`${t.status} IN ('active', 'paused')`),
  ],
);

export interface AiCheckSource {
  url: string;
  domain: string;
  title?: string;
  position: number;
}

export const aiChecks = pgTable(
  "ai_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => neuroPrompts.id, { onDelete: "cascade" }),
    /** Запуск, создавший проверку (трассировка; удаление запуска не теряет базу). */
    runId: uuid("run_id").references(() => runs.id, { onDelete: "set null" }),
    /** Номер повтора промпта в серии (1-based), null у старых записей. */
    repeat: integer("repeat"),
    engine: text("engine").notNull(),
    region: text("region"),
    device: text("device").notNull().default("desktop"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    answerRef: text("answer_ref"),
    screenshotRef: text("screenshot_ref"),
    answerText: text("answer_text"),
    sources: jsonb("sources").$type<AiCheckSource[]>().notNull().default([]),
    brandMentions: jsonb("brand_mentions").$type<Record<string, unknown>>().notNull().default({}),
    competitorMentions: jsonb("competitor_mentions")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    fanoutQueries: jsonb("fanout_queries").$type<string[]>().notNull().default([]),
    siteCited: boolean("site_cited").notNull().default(false),
    siteSourcePosition: integer("site_source_position"),
    /** Патч v3.8.1 §2: характер упоминания URL (эвристика парсера или LLM). */
    citationQuality: text("citation_quality").notNull().default("unknown"),
    /** Спека neuro-sentiment: тональность упоминаний бренда (null — не оценивалось). */
    sentiment: text("sentiment"),
    /** Непрерывный скор тональности -1..1. */
    sentimentScore: numeric("sentiment_score", { precision: 4, scale: 2, mode: "number" }),
    /** Аспекты: {price|quality|support|features|reputation → {sentiment, note}}. */
    sentimentAspects: jsonb("sentiment_aspects")
      .$type<Record<string, { sentiment?: string; note?: string | null }>>()
      .notNull()
      .default({}),
    status: text("status").notNull(),
    method: text("method").notNull().default("browser"),
    sessionId: uuid("session_id"),
  },
  (t) => [
    check(
      "ai_checks_status_chk",
      sql`${t.status} IN ('ok', 'login_required', 'captcha', 'unavailable', 'no_answer')`,
    ),
    check("ai_checks_method_chk", sql`${t.method} = 'browser'`),
    check(
      "ai_checks_engine_chk",
      sql`${t.engine} IN ('yandex','alisa','google','gemini','chatgpt','claude','perplexity','deepseek','qwen','gigachat')`,
    ),
    check(
      "ai_checks_citation_quality_chk",
      sql`${t.citationQuality} IN ('primary_source','listed_among_others','passing_mention','negative','unknown')`,
    ),
    check(
      "ai_checks_sentiment_chk",
      sql`${t.sentiment} IS NULL OR ${t.sentiment} IN ('positive','negative','neutral','mixed')`,
    ),
    index("ai_checks_prompt_engine_idx").on(t.promptId, t.engine, t.checkedAt),
    index("ai_checks_prompt_id_idx").on(t.promptId, t.status),
    index("ai_checks_run_idx").on(t.runId),
    check("ai_checks_repeat_chk", sql`${t.repeat} IS NULL OR ${t.repeat} >= 1`),
  ],
);

/** История состояний canary по движкам (текущий статус — в neuro_engine_health). */
export const neuroEngineHealthHistory = pgTable(
  "neuro_engine_health_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    engine: text("engine").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    driftPercent: numeric("drift_percent", { precision: 5, scale: 2, mode: "number" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("neuro_engine_health_history_status_chk", sql`${t.status} IN ('ok', 'drifted', 'paused')`),
    index("neuro_engine_health_history_engine_idx").on(t.engine, t.checkedAt),
  ],
);

export const neuroMetricsDaily = pgTable(
  "neuro_metrics_daily",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    setId: uuid("set_id")
      .notNull()
      .references(() => neuroPromptSets.id, { onDelete: "cascade" }),
    engine: text("engine").notNull(),
    date: date("date").notNull(),
    promptsChecked: integer("prompts_checked").notNull().default(0),
    mentionRate: numeric("mention_rate", { precision: 5, scale: 4, mode: "number" }),
    citationRate: numeric("citation_rate", { precision: 5, scale: 4, mode: "number" }),
    avgSourcePosition: numeric("avg_source_position", { precision: 6, scale: 2, mode: "number" }),
    sov: numeric("sov", { precision: 6, scale: 4, mode: "number" }),
    sovTracked: numeric("sov_tracked", { precision: 6, scale: 4, mode: "number" }),
    geoRank: numeric("geo_rank", { precision: 5, scale: 2, mode: "number" }),
    /** Патч v3.8.1 §1: доля вариаций интентов с упоминанием бренда. */
    intentMentionRate: numeric("intent_mention_rate", { precision: 5, scale: 4, mode: "number" }),
    /** Патч v3.8.1 §2: счётчики citation_quality (ключи — значения enum). */
    citationQualityCounts: jsonb("citation_quality_counts")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    baseSize: integer("base_size").notNull().default(0),
    breakdown: jsonb("breakdown").$type<Record<string, unknown>>().notNull().default({}),
    trackedSetHash: text("tracked_set_hash"),
  },
  (t) => [
    check(
      "neuro_metrics_engine_chk",
      sql`${t.engine} IN ('yandex','alisa','google','gemini','chatgpt','claude','perplexity','deepseek','qwen','gigachat')`,
    ),
    index("neuro_metrics_tracked_hash_idx").on(t.projectId, t.trackedSetHash),
    // Один агрегат на (проект, набор, движок, дата): повторный расчёт
    // перезаписывает строку, а не размножает её (§13.6).
    uniqueIndex("neuro_metrics_daily_uq").on(t.projectId, t.setId, t.engine, t.date),
  ],
);

/** Патч v3.8.1 §4: статус парсера движка (canary drift). */
export const neuroEngineHealth = pgTable(
  "neuro_engine_health",
  {
    engine: text("engine").primaryKey(),
    status: text("status").notNull().default("ok"),
    reason: text("reason"),
    driftPercent: numeric("drift_percent", { precision: 5, scale: 2, mode: "number" }),
    lastCanaryAt: timestamp("last_canary_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("neuro_engine_health_status_chk", sql`${t.status} IN ('ok', 'drifted', 'paused')`),
  ],
);
