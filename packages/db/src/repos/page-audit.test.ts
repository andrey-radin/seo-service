import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { NotFoundError } from "./access";
import { getProjectPageAudit } from "./projects";

vi.mock("../client", () => ({ currentWorkspaceId: () => "w" }));

const project = "11111111-1111-4111-8111-111111111111";
const actor = { userId: "u", workspaceId: "w", role: "user" as const };
const url = "https://example.org/a?b=2&c=3";
let fixture: DatabaseSync;
let db: Database;

beforeEach(() => {
  fixture = new DatabaseSync(":memory:");
  fixture.function("jsonb_exists", (list, value) => Number(JSON.parse(String(list)).includes(value)));
  fixture.exec(`
    CREATE TABLE projects(id TEXT, workspace_id TEXT, owner_id TEXT, name TEXT, domain TEXT, settings TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO projects(id, workspace_id, owner_id) VALUES ('${project}', 'w', 'u');
    CREATE TABLE runs(id TEXT, project_id TEXT, status TEXT, finished_at TEXT, kind TEXT, tool_id TEXT,
      credits_used INT, created_at TEXT, degradations TEXT);
    INSERT INTO runs(id, project_id, status, finished_at) VALUES
      ('older','${project}','done','2026-01-01'), ('prev','${project}','done','2026-01-02'),
      ('last','${project}','done','2026-01-03'), ('partial','${project}','partial','2026-01-04'),
      ('chat','${project}','done','2026-01-05'), ('foreign','other','done','2026-01-06');
    CREATE TABLE scores(run_id TEXT, kind TEXT, scope TEXT);
    INSERT INTO scores VALUES ('older','seo','site'), ('prev','seo','site'), ('last','seo','site'),
      ('last','seo','site'), ('partial','seo','site'), ('chat','seo','page'), ('foreign','seo','site');
    CREATE TABLE crawl_pages(id TEXT, run_id TEXT, url TEXT, final_url TEXT, status INT, meta TEXT, created_at TEXT);
    INSERT INTO crawl_pages(run_id,url,status,meta) VALUES ('last','${url}',200,'{"title":"Каталог"}'),
      ('prev','${url}',404,'{}'), ('older','${url}',301,'{}'), ('last','https://example.org/a',410,'{}'), ('foreign','${url}',403,'{}');
    CREATE TABLE findings(run_id TEXT, url TEXT, rule_id TEXT, severity TEXT);
    CREATE TABLE strategy_recommendations(id TEXT, workspace_id TEXT, project_id TEXT, data TEXT);
    CREATE TABLE keyword_sets(id TEXT, project_id TEXT);
    CREATE TABLE keywords(id TEXT, set_id TEXT);
    CREATE TABLE positions(keyword_id TEXT, our_urls TEXT);
    INSERT INTO findings VALUES ('prev','${url}','http_status_error','critical'), ('last',NULL,'site','info'),
      ('last','https://example.org/a','other','warning'), ('foreign','${url}','private','info');
    CREATE TABLE todo_tasks(id TEXT, project_id TEXT, affected TEXT, title_ru TEXT, status TEXT, rule_id TEXT, priority INT);
    INSERT INTO todo_tasks VALUES ('task','${project}','["${url}"]','Проверить ответ','done','http_status_error',10),
      ('old','${project}','["https://example.org/old"]','Старая задача','open',NULL,1),
      ('private','other','["${url}"]','Чужая задача','done',NULL,20);
  `);
  db = drizzle(async (sql, params) => ({
    rows: fixture.prepare(sql.replace(/\$\d+/g, "?")).all(...params).map(Object.values),
  })) as unknown as Database;
});

afterEach(() => fixture.close());

it("возвращает два разных аудита, находки и задачи только этого адреса и проекта", async () => {
  const result = await getProjectPageAudit(db, actor, project, url);
  expect(result?.audits).toMatchObject([
    { id: "last", page: { status: 200, meta: { title: "Каталог" } }, findings: [] },
    { id: "prev", page: { status: 404 }, findings: [{ ruleId: "http_status_error", severity: "critical" }] },
  ]);
  expect(result?.tasks).toMatchObject([{ id: "task", status: "done" }]);
});

it("сохраняет пропущенный обход и задачи без аудитных данных, не подставляет старую страницу", async () => {
  fixture.exec("DELETE FROM crawl_pages WHERE run_id = 'last'");
  const result = await getProjectPageAudit(db, actor, project, url);
  expect(result?.audits).toMatchObject([{ id: "last", page: null }, { id: "prev", page: { status: 404 } }]);
  expect(await getProjectPageAudit(db, actor, project, "https://example.org/unknown")).toBeNull();
  fixture.exec("DELETE FROM scores");
  expect(await getProjectPageAudit(db, actor, project, "https://example.org/old")).toMatchObject({
    audits: [], tasks: [{ id: "old" }],
  });
});

it("отказывает при чужом владельце и несовпадении рабочего пространства", async () => {
  await expect(getProjectPageAudit(db, { ...actor, userId: "other" }, project, url)).rejects.toBeInstanceOf(NotFoundError);
  fixture.exec("UPDATE projects SET workspace_id = 'other'");
  await expect(getProjectPageAudit(db, { ...actor, role: "admin" }, project, url)).rejects.toBeInstanceOf(NotFoundError);
});

it("открывает URL из позиций и рекомендаций до первого аудита только в своём проекте", async () => {
  fixture.exec(`
    DELETE FROM scores;
    INSERT INTO keyword_sets VALUES ('s','${project}'),('f','other');
    INSERT INTO keywords VALUES ('k','s'),('k2','f');
    INSERT INTO positions VALUES ('k','["https://example.org/rank"]'),('k2','["https://example.org/foreign"]');
    INSERT INTO strategy_recommendations VALUES ('a','w','${project}','{"url":"https://example.org/advice"}'),
      ('b','w','other','{"url":"https://example.org/foreign"}');
  `);
  for (const path of ["rank", "advice"]) {
    expect(await getProjectPageAudit(db, actor, project, `https://example.org/${path}`)).toEqual({ audits: [], tasks: [] });
  }
  expect(await getProjectPageAudit(db, actor, project, "https://example.org/foreign")).toBeNull();
});
