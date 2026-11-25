import { customType, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { projects } from "./auth";

/** pgvector (EXT-05, T3-02): локальный векторной тип для Drizzle. */
export const vector256 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return "vector(256)";
  },
  toDriver(value) {
    return `[${value.join(",")}]`;
  },
  fromDriver(value) {
    return String(value)
      .replace(/^\[/, "")
      .replace(/\]$/, "")
      .split(",")
      .filter((part) => part.trim().length > 0)
      .map((part) => Number(part));
  },
});

export const embeddingVectors = pgTable(
  "embedding_vectors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    docRef: text("doc_ref").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    contentHash: text("content_hash").notNull(),
    model: text("model").notNull(),
    embedding: vector256("embedding").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("embedding_vectors_project_ref_uq").on(t.projectId, t.docRef),
    index("embedding_vectors_project_idx").on(t.projectId),
    index("embedding_vectors_model_idx").on(t.model),
  ],
);
