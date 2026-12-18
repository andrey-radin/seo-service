import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { heartbeatJob, releaseJobLock } from "./runs";

const JOB_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ID = "worker-current";
const ATTEMPTS = 2;

function queryDatabase() {
  const execute = vi.fn(async (_query: SQL) => ({ rows: [] }));
  return {
    db: { execute } as unknown as Database,
    execute,
  };
}

describe("job lease attempt fencing", () => {
  it("heartbeats only the exact claimed attempt", async () => {
    const { db, execute } = queryDatabase();

    await heartbeatJob(db, JOB_ID, WORKER_ID, ATTEMPTS);

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain("locked_by =");
    expect(query.sql).toContain("attempts =");
    expect(query.params).toEqual(expect.arrayContaining([JOB_ID, WORKER_ID, ATTEMPTS]));
  });

  it("releases only the exact claimed attempt", async () => {
    const { db, execute } = queryDatabase();

    await releaseJobLock(db, JOB_ID, WORKER_ID, ATTEMPTS);

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain("locked_by =");
    expect(query.sql).toContain("attempts =");
    expect(query.params).toEqual(expect.arrayContaining([JOB_ID, WORKER_ID, ATTEMPTS]));
  });
});
