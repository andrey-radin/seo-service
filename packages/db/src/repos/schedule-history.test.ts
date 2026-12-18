import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { NotFoundError } from "./access";
import { listScheduleHistory } from "./scheduling";

const actor = { userId: "11111111-1111-4111-8111-111111111111", workspaceId: "22222222-2222-4222-8222-222222222222", role: "user" as const };
const project = "33333333-3333-4333-8333-333333333333";
vi.mock("../client", () => ({ currentWorkspaceId: () => actor.workspaceId }));
let fixture: DatabaseSync;
let db: Database;

beforeEach(() => {
  fixture = new DatabaseSync(":memory:");
  fixture.exec(`
    CREATE TABLE projects(id TEXT, workspace_id TEXT, owner_id TEXT, name TEXT, domain TEXT, settings TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO projects(id, workspace_id, owner_id) VALUES ('${project}','${actor.workspaceId}','${actor.userId}');
    CREATE TABLE content_schedules(id TEXT, project_id TEXT, workspace_id TEXT, kind TEXT);
    INSERT INTO content_schedules VALUES ('s','${project}','${actor.workspaceId}','digest_weekly'),
      ('site','${project}','${actor.workspaceId}','monitoring'), ('f','other','${actor.workspaceId}','digest_weekly');
    CREATE TABLE schedule_occurrences(id TEXT, schedule_id TEXT, workspace_id TEXT, scheduled_at TEXT, status TEXT, run_id TEXT, error TEXT);
    INSERT INTO schedule_occurrences VALUES
      ('o1','s','${actor.workspaceId}','2026-01-02','done','r',NULL),
      ('o2','s','${actor.workspaceId}','2026-01-09','failed','err','Scheduled run failed'),
      ('o3','site','${actor.workspaceId}','2026-01-08','done','web',NULL),
      ('o4','s','other','2026-01-10','done','foreign',NULL),
      ('o5','f','${actor.workspaceId}','2026-01-11','done','foreign',NULL);
    CREATE TABLE runs(id TEXT, project_id TEXT, status TEXT, manifest TEXT);
    INSERT INTO runs VALUES ('r','${project}','done','{"reportPeriod":{"from":"2025-12-26","to":"2026-01-02"}}'),
      ('err','${project}','failed','{}'),('web','${project}','partial','{"monitoring":{"from":"2025-12-11","to":"2026-01-08"}}'),
      ('foreign','other','done','{}');
    CREATE TABLE jobs(run_id TEXT, error_class TEXT, status TEXT, updated_at TEXT, kind TEXT);
    INSERT INTO jobs VALUES ('err','timeout','failed','2026-01-09','report_render');
    CREATE TABLE reports(id TEXT, run_id TEXT, template TEXT, format TEXT, path TEXT);
    INSERT INTO reports VALUES ('doc','r','weekly_digest','docx','digest.docx'),('foreign','foreign','weekly_digest','docx','foreign.docx'),
      ('wrong','r','project_summary','docx','summary.docx'),('table','web','monitoring','xlsx','data.xlsx');
  `);
  db = drizzle(async (sql, params) => {
    // Drizzle получает столбцы по порядку, включая одноимённые id из разных таблиц.
    const statement = fixture.prepare(sql.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return { rows: statement.all(...params) };
  }) as unknown as Database;
});
afterEach(() => fixture.close());

it("отделяет периоды, статусы запуска и документы своего проекта", async () => {
  const history = await listScheduleHistory(db, actor, project, ["s", "site", "f"]);
  expect(history.filter((row) => row.scheduleId === "s")).toMatchObject([
    { runId: "err", status: "failed", errorClass: "timeout", reportId: null },
    { runId: "r", status: "done", reportId: "doc", from: "2025-12-26", to: "2026-01-02" },
  ]);
  expect(history.find((row) => row.scheduleId === "site")).toMatchObject({ status: "partial", reportId: "table", to: "2026-01-08" });
  expect(history).toHaveLength(3);
  fixture.exec("UPDATE projects SET owner_id = 'other'");
  await expect(listScheduleHistory(db, actor, project, ["s"])).rejects.toBeInstanceOf(NotFoundError);
});

it("ограничивает историю отдельно для каждого расписания и не теряет ошибки до постановки в очередь", async () => {
  for (let day = 10; day <= 15; day++) {
    fixture.exec(`INSERT INTO schedule_occurrences VALUES ('id${day}','s','${actor.workspaceId}','2026-01-${day}','failed',NULL,'Schedule disabled')`);
  }
  const history = await listScheduleHistory(db, actor, project, ["s", "site"]);
  const digest = history.filter((row) => row.scheduleId === "s");
  expect(digest).toHaveLength(5);
  expect(digest[0]).toMatchObject({ id: "id15", runId: null, error: "Schedule disabled" });
  expect(history).toHaveLength(6);
});
