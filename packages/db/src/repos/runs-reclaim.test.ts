import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { Database } from "../client";
import { reclaimStaleJobs } from "./runs";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const STALE_RETRY_ID = "22222222-2222-4222-8222-222222222222";
const STALE_DEAD_ID = "33333333-3333-4333-8333-333333333333";
const EXISTING_DEAD_ID = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

function fakeDatabase(rows: Row[]) {
  const dialect = new PgDialect();
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const chain = {
    async execute(query: SQL): Promise<{ rows: Row[] }> {
      const compiled = dialect.sqlToQuery(query);
      const sql = compiled.sql.replace(/\s+/g, " ").trim();
      queries.push({ sql, params: compiled.params });
      if (sql !== "SELECT id, run_id AS \"runId\", died FROM public.broker_reclaim_jobs($1, $2)") {
        throw new Error(`Unexpected SQL in reclaim fake: ${sql}`);
      }
      return { rows: rows.map((row) => ({ ...row })) };
    },
  };

  return { db: chain as unknown as Database, queries };
}

describe("reclaimStaleJobs", () => {
  it("delegates cross-workspace recovery to the pinned broker and maps durable outcomes", async () => {
    const fake = fakeDatabase([
      { id: STALE_RETRY_ID, runId: RUN_ID, died: false },
      { id: STALE_DEAD_ID, runId: RUN_ID, died: true },
      { id: EXISTING_DEAD_ID, runId: RUN_ID, died: true },
    ]);

    const result = await reclaimStaleJobs(fake.db, 10, "service");

    expect(result.requeued).toBe(1);
    expect(result.deadJobIds).toEqual([STALE_DEAD_ID, EXISTING_DEAD_ID]);
    expect(result.dead).toEqual([
      { jobId: STALE_DEAD_ID, runId: RUN_ID },
      { jobId: EXISTING_DEAD_ID, runId: RUN_ID },
    ]);
    expect(fake.queries).toEqual([{
      sql: "SELECT id, run_id AS \"runId\", died FROM public.broker_reclaim_jobs($1, $2)",
      params: [10, "service"],
    }]);
  });

  it("binds an omitted lane as SQL NULL and preserves an empty recovery result", async () => {
    const fake = fakeDatabase([]);

    await expect(reclaimStaleJobs(fake.db, 15)).resolves.toEqual({
      requeued: 0,
      deadJobIds: [],
      dead: [],
    });
    expect(fake.queries).toEqual([{
      sql: "SELECT id, run_id AS \"runId\", died FROM public.broker_reclaim_jobs($1, $2)",
      params: [15, null],
    }]);
  });
});
