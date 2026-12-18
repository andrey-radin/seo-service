import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Database } from "@seo/db";
import { expect, it } from "vitest";
import { readRunHistory, parseRunFilters } from "./run-history";
import { runToolLabel } from "./tool-titles";

it("ищет до пагинации, различает одноимённые проекты и не возвращает чужие запуски", async () => {
  const fixture = new DatabaseSync(":memory:");
  const project = "11111111-1111-4111-8111-111111111111";
  try {
    fixture.exec(`CREATE TABLE projects(id TEXT, name TEXT, domain TEXT);
      CREATE TABLE runs(id TEXT, initiated_by TEXT, project_id TEXT, created_at TEXT, finished_at TEXT,
        tool_id TEXT, kind TEXT, status TEXT, credits_reserved INT, credits_used INT, degradations TEXT);
      INSERT INTO projects VALUES ('${project}','Alpha','one.test'),('b','Alpha','two.test');
      INSERT INTO runs(id,initiated_by,project_id,created_at,tool_id,status,kind) VALUES
        ('old','me','${project}','2026-01-01T21:00:00.000Z','quick_audit','failed','audit'),
        ('other','someone','${project}','2026-01-01T21:00:00.000Z','quick_audit','failed','audit');`);
    const insert = fixture.prepare("INSERT INTO runs(id,initiated_by,project_id,created_at,status) VALUES (?,'me','b','2026-01-02T21:00:00.000Z','done')");
    for (let n = 0; n < 50; n++) insert.run(`r${n}`);
    const db = drizzle(async (sql, params) => ({
      rows: fixture.prepare(sql.replace(/\$\d+/g, "?")).all(...params).map(Object.values),
    })) as unknown as Database;
    const search = async (params: Record<string, string>) => {
      const { rows } = await readRunHistory(db, "me", parseRunFilters(params));
      return rows.map((row) => row.id);
    };
    expect(await search({})).toHaveLength(50);
    expect(await search({ q: "Alpha", page: "2" })).toEqual(["old"]);
    expect(await search({ q: runToolLabel("quick_audit")! })).toEqual(["old"]);
    expect(await search({ q: "old" })).toEqual(["old"]);
    expect(await search({ project })).toEqual(["old"]);
    expect(await search({ status: "failed" })).toEqual(["old"]);
    expect(await search({ from: "2026-01-02", to: "2026-01-02" })).toEqual(["old"]);
    expect(await search({ q: "%" })).toEqual([]);
  } finally {
    fixture.close();
  }
});

it("отбрасывает некорректные параметры", () => {
  expect(parseRunFilters({ page: "-3", project: "?", from: "2026-02-31", q: ["a", "b"] }))
    .toMatchObject({ page: 1, project: "", from: "", q: "" });
});
