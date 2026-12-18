import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import type { Database } from "../client";
import { getLatestRunWithFindings } from "./projects";

it("чистый аудит заменяет старые ошибки, частичные и посторонние запуски его не вытесняют", async () => {
  const fixture = new DatabaseSync(":memory:");
  try {
    fixture.exec(`
      CREATE TABLE runs (id TEXT, project_id TEXT, status TEXT, finished_at TEXT,
        kind TEXT, tool_id TEXT, credits_used INT, created_at TEXT, degradations TEXT);
      CREATE TABLE scores (run_id TEXT, kind TEXT, scope TEXT);
      CREATE TABLE findings (run_id TEXT);
      INSERT INTO runs (id, project_id, status, finished_at) VALUES
        ('old','p','done','2026-01-01'), ('clean','p','done','2026-01-02'),
        ('partial','p','partial','2026-01-03'), ('chat','p','done','2026-01-04'),
        ('other','q','done','2026-01-05'), ('unfinished','p','done',NULL);
      INSERT INTO findings VALUES ('old');
      INSERT INTO scores VALUES ('old','seo','site'), ('clean','seo','site'),
        ('partial','seo','site'), ('other','seo','site'), ('unfinished','seo','site');
    `);
    const db = drizzle(async (sql, params) => {
      const statement = fixture.prepare(sql.replace(/\$\d+/g, "?"));
      return { rows: statement.all(...params).map(Object.values) };
    }) as unknown as Database;
    expect((await getLatestRunWithFindings(db, "p"))?.id).toBe("clean");
    expect(await getLatestRunWithFindings(db, "missing")).toBeNull();
  } finally {
    fixture.close();
  }
});
