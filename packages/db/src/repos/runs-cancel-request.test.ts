import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema/index";
import { isJobCancelRequested } from "./runs";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_JOB_ID = "99999999-9999-4999-8999-999999999999";

function queryCaptureDatabase(cancelRequested: boolean | null, visibleJobId = JOB_ID) {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (config: { text: string; values?: unknown[] }, values?: unknown[]) => {
      const boundValues = values ?? config.values ?? [];
      queries.push({ text: config.text, values: boundValues });
      if (cancelRequested === null || boundValues[0] !== visibleJobId) return { rows: [] };
      return { rows: [{ cancelRequested }] };
    }),
  };
  const db = drizzle(client as unknown as PoolClient, { schema }) as Database;
  return { db, queries };
}

describe("isJobCancelRequested", () => {
  it("routes the check through the approved cross-workspace broker", async () => {
    const { db, queries } = queryCaptureDatabase(true);

    await expect(isJobCancelRequested(db, JOB_ID)).resolves.toBe(true);

    expect(queries).toHaveLength(1);
    const normalized = queries[0]!.text.replace(/\s+/g, " ");
    expect(normalized).toContain('broker_is_job_cancel_requested');
    expect(normalized).toMatch(/SELECT public\.broker_is_job_cancel_requested\(\$1\) AS "cancelRequested"/);
    expect(queries[0]!.values).toEqual([JOB_ID]);
  });

  it("returns false for an existing row whose markers are both false", async () => {
    const { db } = queryCaptureDatabase(false);

    await expect(isJobCancelRequested(db, JOB_ID)).resolves.toBe(false);
  });

  it("does not turn a different bound job into a cancellation result", async () => {
    const { db, queries } = queryCaptureDatabase(true);

    await expect(isJobCancelRequested(db, OTHER_JOB_ID)).resolves.toBe(false);
    expect(queries[0]!.values).toEqual([OTHER_JOB_ID]);
  });

  it("returns false when the job no longer exists", async () => {
    const { db } = queryCaptureDatabase(null);

    await expect(isJobCancelRequested(db, JOB_ID)).resolves.toBe(false);
  });
});
