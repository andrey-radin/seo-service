import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema/index";
import { listSemanticPlanningRows } from "./semantics";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const REGION = "213";

function queryCaptureDatabase() {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (config: { text: string; values?: unknown[] }, values?: unknown[]) => {
      const bound = values ?? config.values ?? [];
      queries.push({ text: config.text, values: bound });
      return {
        rows: [{
          phrase: "seo аудит",
          source: "wordstat",
          collectedAt: new Date("2026-11-27T10:00:00.000Z"),
          shows: 120,
          intent: "informational",
          commerciality: 20,
          competition: 40,
          used: false,
        }],
      };
    }),
  };
  const db = drizzle(client as unknown as PoolClient, { schema }) as Database;
  return { db, queries };
}

describe("listSemanticPlanningRows", () => {
  it("reads measured project queries with provenance and used-key guards", async () => {
    const { db, queries } = queryCaptureDatabase();

    await expect(listSemanticPlanningRows(db, { projectId: PROJECT_ID, region: REGION })).resolves.toEqual([
      expect.objectContaining({ phrase: "seo аудит", source: "wordstat", shows: 120, used: false }),
    ]);

    expect(queries).toHaveLength(1);
    const normalized = queries[0]!.text.replace(/\s+/g, " ");
    expect(normalized).toContain("FROM keywords k");
    expect(normalized).toContain("JOIN keyword_sets ks");
    expect(normalized).toContain("LEFT JOIN LATERAL");
    expect(normalized).toContain("wordstat_results");
    expect(normalized).toContain("query_metrics q");
    expect(normalized).toContain("keyword_targets kt");
    expect(normalized).toContain("content_keyword_claims ckc");
    expect(normalized).toContain("lower(ckc.phrase) = lower(k.phrase)");
    expect(queries[0]!.values).toContain(PROJECT_ID);
    expect(queries[0]!.values).toContain(REGION);
  });
});
