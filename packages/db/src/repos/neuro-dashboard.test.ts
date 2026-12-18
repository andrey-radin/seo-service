import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema/index";
import {
  aggregateNeuroPromptWindows,
  listLatestNeuroPromptChecks,
} from "./neuro";
import { getWordstatPhraseRows } from "./semantics";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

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

describe("listLatestNeuroPromptChecks", () => {
  it("берёт последний ok-чек на промпт×движок за окно", async () => {
    const { db, queries } = captureDb();
    await listLatestNeuroPromptChecks(db, { projectId: PROJECT_ID, days: 90 });
    expect(queries).toHaveLength(1);
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("DISTINCT ON");
    expect(sqlText).toContain("ai_checks");
    expect(sqlText).toContain("neuro_prompts");
    expect(sqlText).toContain("neuro_prompt_sets");
    expect(sqlText).toContain("status = 'ok'");
    expect(sqlText).toContain("project_id");
    expect(queries[0]!.values).toContain(PROJECT_ID);
  });

  it("фильтрует по набору и движку, когда они переданы", async () => {
    const { db, queries } = captureDb();
    const SET = "22222222-2222-4222-8222-222222222222";
    await listLatestNeuroPromptChecks(db, { projectId: PROJECT_ID, days: 30, setId: SET, engine: "chatgpt" });
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("np.set_id");
    expect(sqlText).toContain("c.engine");
    expect(queries[0]!.values).toEqual(expect.arrayContaining([SET, "chatgpt"]));
  });
});

describe("aggregateNeuroPromptWindows", () => {
  it("агрегирует ok/mentioned/cited по промптам в окне", async () => {
    const { db, queries } = captureDb([
      { promptId: "p1", ok: "3", mentioned: "2", cited: "1" },
    ]);
    const from = new Date("2026-10-01T00:00:00Z");
    const to = new Date("2026-10-31T00:00:00Z");
    const rows = await aggregateNeuroPromptWindows(db, { projectId: PROJECT_ID, from, to });
    expect(rows).toEqual([
      { promptId: "p1", ok: 3, mentioned: 2, cited: 1 },
    ]);
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("GROUP BY");
    expect(sqlText).toContain("brand_mentions");
    expect(sqlText).toContain("site_cited");
    expect(queries[0]!.values).toContain(PROJECT_ID);
    expect(queries[0]!.values).toContain(from);
    expect(queries[0]!.values).toContain(to);
  });

  it("фильтрует окно по набору и движку", async () => {
    const { db, queries } = captureDb([]);
    const SET = "22222222-2222-4222-8222-222222222222";
    await aggregateNeuroPromptWindows(db, {
      projectId: PROJECT_ID,
      from: new Date("2026-10-01T00:00:00Z"),
      to: new Date("2026-10-31T00:00:00Z"),
      setId: SET,
      engine: "yandex",
    });
    expect(queries[0]!.values).toEqual(expect.arrayContaining([SET, "yandex"]));
  });
});

describe("getWordstatPhraseRows", () => {
  it("ищет частоты по нормализованным ключам фраз без фильтра региона", async () => {
    const { db, queries } = captureDb([
      {
        phraseKey: "какой банк",
        region: "213",
        freqType: "phrase",
        shows: 120,
        collectedAt: new Date("2026-10-01T00:00:00Z"),
      },
    ]);
    const rows = await getWordstatPhraseRows(db, ["какой банк", "вклад под 20"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phraseKey: "какой банк", region: "213", freqType: "phrase", shows: 120 });
    const sqlText = queries[0]!.text.replace(/\s+/g, " ");
    expect(sqlText).toContain("wordstat_results");
    expect(sqlText).toContain("regexp_replace");
    expect(sqlText).not.toContain("region =");
    expect(queries[0]!.values).toEqual(
      expect.arrayContaining(["какой банк", "вклад под 20"]),
    );
  });
});
