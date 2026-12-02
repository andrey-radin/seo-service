import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../client";
import { NotFoundError } from "./access";
import { getSerpAiCoverage } from "./serp";

const WORKSPACE = "workspace-1";
const PROJECT = "11111111-1111-4111-8111-111111111111";

function database(options: {
  projectWorkspaceId: string | null;
  aggregateRow?: Record<string, number> | null;
}) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.limit = vi.fn(async () =>
    options.projectWorkspaceId ? [{ workspaceId: options.projectWorkspaceId }] : [],
  );
  const execute = vi.fn(async (_query: SQL) => ({
    rows: options.aggregateRow ? [options.aggregateRow] : [],
  }));
  const db = {
    ...chain,
    execute,
  } as unknown as Database;
  return { db, execute };
}

beforeEach(() => vi.clearAllMocks());

describe("getSerpAiCoverage (ai-serp-visibility)", () => {
  it("считает долю запросов с AI-блоками по последним строкам кэша", async () => {
    const fake = database({
      projectWorkspaceId: WORKSPACE,
      aggregateRow: {
        queries_checked: 10,
        queries_with_ai: 4,
        ai_overview: 3,
        ai_mode: 1,
        alice: 1,
      },
    });
    const coverage = await getSerpAiCoverage(fake.db, WORKSPACE, PROJECT);
    expect(coverage).toEqual({
      queriesChecked: 10,
      queriesWithAi: 4,
      share: 0.4,
      byFeature: { aiOverview: 3, aiMode: 1, alice: 1 },
    });
    expect(fake.execute).toHaveBeenCalledTimes(1);
    // DISTINCT ON: одна строка на (engine, query, region, device); проект — binding.
    const query = new PgDialect().sqlToQuery(fake.execute.mock.calls[0]![0] as SQL);
    expect(query.sql).toContain("DISTINCT ON");
    expect(query.params).toContain(PROJECT);
  });

  it("пустой кэш → share=null (нет данных ≠ 0%)", async () => {
    const fake = database({
      projectWorkspaceId: WORKSPACE,
      aggregateRow: {
        queries_checked: 0,
        queries_with_ai: 0,
        ai_overview: 0,
        ai_mode: 0,
        alice: 0,
      },
    });
    const coverage = await getSerpAiCoverage(fake.db, WORKSPACE, PROJECT);
    expect(coverage.queriesChecked).toBe(0);
    expect(coverage.share).toBeNull();
  });

  it("чужой или несуществующий проект → NotFoundError без агрегат-запроса", async () => {
    const foreign = database({ projectWorkspaceId: "other-workspace" });
    await expect(getSerpAiCoverage(foreign.db, WORKSPACE, PROJECT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(foreign.execute).not.toHaveBeenCalled();

    const missing = database({ projectWorkspaceId: null });
    await expect(getSerpAiCoverage(missing.db, WORKSPACE, PROJECT)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(missing.execute).not.toHaveBeenCalled();
  });
});
