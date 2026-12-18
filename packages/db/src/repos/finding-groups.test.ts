import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it } from "vitest";
import type { Database } from "../client";
import { listFindingGroups, listFindingUrls } from "./crawl";

it("отделяет находки от уникальных страниц и выдаёт URL только нужного проекта и запуска", async () => {
  const fixture = new DatabaseSync(":memory:");
  try {
    fixture.exec(`CREATE TABLE runs(id TEXT, project_id TEXT);
      INSERT INTO runs VALUES ('a','p'),('b','q');
      CREATE TABLE findings(run_id TEXT, rule_id TEXT, severity TEXT, url TEXT);
      INSERT INTO findings VALUES ('a','h','warning','a'),('a','h','warning','a'),
        ('a','h','critical','a'),('a','h','info',NULL),('b','h','info','other');`);
    const insert = fixture.prepare("INSERT INTO findings VALUES ('a','h','critical',?)");
    for (let i = 10; i < 31; i++) insert.run(`b${i}`);
    const db = drizzle(async (sql, params) => ({
      rows: fixture.prepare(sql.replace(/\$\d+/g, "?")).all(...params).map(Object.values),
    })) as unknown as Database;
    const groups = await listFindingGroups(db, "a");
    expect(groups).toEqual([{ ruleId: "h", pages: 22, critical: 22, warning: 2, info: 1,
      criticalPages: 22, warningPages: 1, infoPages: 0 }]);
    expect(await listFindingUrls(db, "p", "a", "h", "all", 0)).toHaveLength(20);
    expect(await listFindingUrls(db, "p", "a", "h", "all", 20)).toEqual(["b29", "b30"]);
    expect(await listFindingUrls(db, "p", "a", "h", "warning", 0)).toEqual(["a"]);
    expect(await listFindingUrls(db, "p", "b", "h", "all", 0)).toEqual([]);
  } finally {
    fixture.close();
  }
});
