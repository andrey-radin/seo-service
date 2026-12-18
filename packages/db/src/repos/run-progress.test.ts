import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema/index";
import { listActiveRunProgress, listUserRecentRuns } from "./run-progress";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function captureDb(rows: unknown[] = []) {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (config: { text: string; values?: unknown[] }, values?: unknown[]) => {
      const bound = values ?? config.values ?? [];
      queries.push({ text: config.text, values: bound });
      return { rows };
    }),
  };
  const db = drizzle(client as unknown as PoolClient, { schema }) as Database;
  return { db, queries };
}

describe("listActiveRunProgress", () => {
  it("читает активные и недавно завершённые прогоны пользователя с прогрессом джоб", async () => {
    const { db, queries } = captureDb([
      {
        runId: "r1",
        projectId: "p1",
        status: "running",
        doneJobs: "3",
        totalJobs: "5",
        runningKinds: ["crawl"],
        runningCompleteness: "0.40",
      },
    ]);
    const rows = await listActiveRunProgress(db, USER_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      runId: "r1",
      projectId: "p1",
      status: "running",
      doneJobs: 3,
      totalJobs: 5,
      runningKinds: ["crawl"],
      runningCompleteness: 0.4,
    });
    expect(queries).toHaveLength(1);
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("runs");
    expect(sqlText).toContain("jobs");
    expect(sqlText).toContain("initiated_by");
    expect(sqlText).toContain("queued");
    expect(sqlText).toContain("running");
    expect(sqlText).toContain("paused");
    expect(sqlText).toContain("finished_at");
    expect(queries[0]!.values).toContain(USER_ID);
  });

  it("прогон без projectId и без running-джоб → null-поля", async () => {
    const { db } = captureDb([
      {
        runId: "r2",
        projectId: null,
        status: "queued",
        doneJobs: "0",
        totalJobs: "0",
        runningKinds: null,
        runningCompleteness: null,
      },
    ]);
    const rows = await listActiveRunProgress(db, USER_ID);
    expect(rows[0]).toMatchObject({
      runId: "r2",
      projectId: null,
      doneJobs: 0,
      totalJobs: 0,
      runningKinds: [],
      runningCompleteness: null,
    });
  });

  it("пустой ответ → пустой массив", async () => {
    const { db } = captureDb();
    await expect(listActiveRunProgress(db, USER_ID)).resolves.toEqual([]);
  });
});

describe("listUserRecentRuns", () => {
  it("возвращает последние прогоны пользователя с маппингом полей", async () => {
    const { db, queries } = captureDb([
      {
        id: "r1",
        toolId: "site_audit",
        kind: "tool",
        status: "done",
        createdAt: new Date("2026-12-01T10:00:00Z"),
        finishedAt: new Date("2026-12-01T10:05:00Z"),
        creditsUsed: "12.5",
        creditsReserved: "20",
        degradations: ["cloud_serp"],
      },
    ]);
    const rows = await listUserRecentRuns(db, USER_ID, 50);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "r1",
      toolId: "site_audit",
      creditsUsed: 12.5,
      creditsReserved: 20,
      degradations: ["cloud_serp"],
    });
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("initiated_by");
    expect(sqlText).toContain("ORDER BY");
    expect(queries[0]!.values).toContain(USER_ID);
    expect(queries[0]!.values).toContain(50);
  });

  it("null-поля → безопасные значения", async () => {
    const { db } = captureDb([
      {
        id: "r2",
        toolId: null,
        kind: "audit",
        status: "queued",
        createdAt: new Date(),
        finishedAt: null,
        creditsUsed: "0",
        creditsReserved: "0",
        degradations: null,
      },
    ]);
    const rows = await listUserRecentRuns(db, USER_ID);
    expect(rows[0]).toMatchObject({ toolId: null, degradations: [], creditsUsed: 0 });
  });
});
