import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { runs } from "./runs";

/** ТЗ §5.3: краул. */

export const crawlPages = pgTable(
  "crawl_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    finalUrl: text("final_url"),
    status: integer("status"),
    depth: integer("depth").notNull().default(0),
    rendered: boolean("rendered").notNull().default(false),
    evidenceRef: text("evidence_ref"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crawl_pages_run_url_idx").on(t.runId, t.url),
    index("crawl_pages_run_status_idx").on(t.runId, t.status),
  ],
);

export const crawlLinks = pgTable(
  "crawl_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    src: text("src").notNull(),
    dst: text("dst").notNull(),
    anchor: text("anchor"),
    rel: text("rel"),
    internal: boolean("internal").notNull().default(true),
  },
  (t) => [
    index("crawl_links_run_src_idx").on(t.runId, t.src),
    index("crawl_links_run_dst_idx").on(t.runId, t.dst),
    index("crawl_links_run_internal_idx").on(t.runId, t.internal),
  ],
);
