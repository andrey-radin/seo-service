import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema/index";
import { listAdminJobs } from "./queue";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

function queryCaptureDatabase() {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (config: { text: string; values?: unknown[] }, values?: unknown[]) => {
      queries.push({ text: config.text, values: values ?? config.values ?? [] });
      return { rows: [] };
    }),
  };
  const db = drizzle(client as unknown as PoolClient, { schema }) as Database;
  return { db, queries };
}

describe("listAdminJobs tenant isolation", () => {
  it("filters active jobs and archive by the same project-or-initiator workspace", async () => {
    const { db, queries } = queryCaptureDatabase();

    const result = await listAdminJobs(db, { workspaceId: WORKSPACE_ID, status: "dead" });

    expect(result).toEqual({ jobs: [], archive: [] });
    expect(queries).toHaveLength(2);
    for (const [index, query] of queries.entries()) {
      const normalized = query.text.replace(/\s+/g, " ");
      const source = index === 0 ? "jobs" : "jobs_archive";
      expect(normalized).toContain(`from "${source}"`);
      expect(normalized).toContain(`"${source}"."run_id" = "runs"."id"`);
      expect(normalized).toContain('left join "projects"');
      expect(normalized).toContain('left join "users"');
      expect(normalized).toContain('"runs"."project_id" = "projects"."id"');
      expect(normalized).toContain('"runs"."initiated_by" = "users"."id"');

      const tenant = normalized.match(
        /coalesce\("projects"\."workspace_id", "users"\."workspace_id"\) = \$(\d+)/,
      );
      expect(tenant).not.toBeNull();
      const whereIndex = normalized.lastIndexOf(" where ");
      expect(whereIndex).toBeGreaterThan(-1);
      expect(tenant!.index!).toBeGreaterThan(whereIndex);
      expect(query.values[Number(tenant![1]) - 1]).toBe(WORKSPACE_ID);
    }
    const active = queries[0]!;
    const status = active.text.match(/"jobs"\."status" = \$(\d+)/);
    expect(status).not.toBeNull();
    expect(active.values[Number(status![1]) - 1]).toBe("dead");
    expect(queries[1]!.text).toContain('"jobs_archive"');
  });
});
