import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import type { Database } from "../client";
import type * as ClientModule from "../client";
import { emitNotification } from "./notifications";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const UUID_DEFAULT = "lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-a'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))";

it("при нулевом окне повтор меняет ссылку без нового уведомления, недели и получатели независимы", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE users(id TEXT, workspace_id TEXT);
    INSERT INTO users VALUES ('u', '${WORKSPACE}'), ('other', '${WORKSPACE}');
    CREATE TABLE notification_rules(workspace_id TEXT, kind TEXT, dedup_window_minutes INT, severity TEXT, action_required INT, enabled INT);
    CREATE TABLE notifications(id TEXT PRIMARY KEY DEFAULT (${UUID_DEFAULT}), user_id TEXT, project_id TEXT, kind TEXT, severity TEXT, title_ru TEXT,
      body_ru TEXT, entity_type TEXT, entity_id TEXT, action_required INT, dedup_key TEXT, read_at TEXT, created_at TEXT DEFAULT '2026-01-01T00:00:00Z', expires_at TEXT);
    CREATE TABLE notification_outbox(id TEXT PRIMARY KEY DEFAULT (${UUID_DEFAULT}), workspace_id TEXT, event_type TEXT, aggregate_type TEXT,
      aggregate_id TEXT, dedupe_key TEXT, payload TEXT, status TEXT DEFAULT 'pending', attempts INT DEFAULT 0, available_at TEXT, processed_at TEXT,
      error TEXT, created_at TEXT DEFAULT '2026-01-01T00:00:00Z', UNIQUE(workspace_id, dedupe_key));
  `);
  let signals = 0;
  let locks = 0;
  let inTransaction = false;
  const db = drizzle(async (query, params) => {
    if (query.includes("pg_advisory_xact_lock")) {
      expect(inTransaction).toBe(true);
      locks++;
      return { rows: [] };
    }
    if (query.includes("pg_notify")) {
      signals++;
      return { rows: [] };
    }
    let statement = query.replace(/\$\d+/g, "?");
    if (/insert into "(?:notifications|notification_outbox)"/.test(query)) {
      statement = statement.replace("values (default,", `values ('${randomUUID()}',`);
    }
    statement = statement.replace(/\bdefault\b/gi, "NULL");
    return { rows: sql.prepare(statement).all(...params.map((p) => typeof p === "boolean" ? Number(p) : p)).map(Object.values) };
  }) as unknown as Database;
  Object.assign(db, { transaction: async (fn: (tx: Database) => Promise<unknown>) => {
    inTransaction = true;
    try { return await fn(db); } finally { inTransaction = false; }
  } });
  scope.workspaceId = WORKSPACE;
  const send = (entityId: string, week = "W04", userId = "u", projectId = "p") => emitNotification(db, {
    kind: "weekly_digest", severity: "info", titleRu: "Готово", projectId, userId, entityType: "report", entityId,
    deliveryDedupeKey: `weekly_digest:${projectId}:2026-${week}`,
  });
  try {
    await send("a");
    sql.exec("UPDATE notifications SET read_at='2026-01-20'");
    expect(await send("b")).toBeNull();
    await send("c", "W05");
    await send("d", "W04", "other");
    await send("e", "W04", "u", "other-project");
    expect(sql.prepare("SELECT entity_id, read_at FROM notifications ORDER BY rowid").all().map(Object.values)).toEqual([
      ["b", "2026-01-20"], ["c", null], ["d", null], ["e", null],
    ]);
    expect(signals).toBe(4);
    expect(locks).toBe(5);
    const outbox = sql.prepare("SELECT event_type FROM notification_outbox ORDER BY rowid").all().map(Object.values);
    expect(outbox).toHaveLength(8);
    expect(outbox.filter(([type]) => type === "notification.telegram")).toHaveLength(4);
    expect(outbox.filter(([type]) => type === "notification.smtp")).toHaveLength(4);
  } finally { sql.close(); }
});
