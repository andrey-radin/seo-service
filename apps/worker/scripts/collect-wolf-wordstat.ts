import { readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { createDb } from "@seo/db";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { createDbDomainStore } from "../src/handlers/store";
import { createWordstatCollectHandler } from "../src/handlers/wordstat-collect";
import { createTestContext } from "../src/handlers/test-support";

loadRuntimeDotEnv(defaultDotEnvPaths());

const WORKSPACE_ID = "a4373e9b-5e8a-45d2-9d2d-24d2ff3ea19d";
const PROJECT_ID = "cd41bb98-836d-4389-8d37-a582c40295ec";
const QUEUE = process.env.WORDSTAT_QUEUE_PATH ?? "D:/template/data/reports/wolf/wolf-wordstat-queue.csv";
const OUT = "D:/template/data/reports/wolf/wordstat-collection-summary.json";

function parseCsv(raw: string): string[] {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  return lines.slice(1).map((line) => {
    const match = line.match(/^("(?:[^"]|"")*"|[^,]*)/);
    return (match?.[1] ?? "").replace(/^"|"$/g, "").replace(/""/g, '"').trim();
  }).filter((phrase) => phrase && phrase !== "query");
}

async function main(): Promise<void> {
  const phrases = parseCsv(readFileSync(QUEUE, "utf8"));
  const handle = createDb(process.env.DATABASE_URL!);
  const batches: Array<{ batch: number; phrases: number; status: string; error?: string }> = [];
  try {
    const startOffset = Number(process.env.WORDSTAT_START_OFFSET ?? 0);
  for (let offset = startOffset; offset < phrases.length; offset += 200) {
      const batch = phrases.slice(offset, offset + 200);
      const batchNo = Math.floor(offset / 200) + 1;
      console.log(JSON.stringify({ stage: "batch-start", batch: batchNo, phrases: batch.length, offset }));
      try {
        await handle.withWorkspace(WORKSPACE_ID, async () => {
          const store = createDbDomainStore(handle.db);
          const { ctx } = createTestContext({
            kind: "wordstat_collect",
            lane: "browser",
            method: "browser",
            payload: { projectId: PROJECT_ID, phrases: batch, region: "213", freqType: "base" },
          });
          await createWordstatCollectHandler(store, {
            cookiesPath: "C:/Temp/opencode/wordstat-session-cookies.json",
            storageStatePath: "C:/Temp/opencode/wordstat-session-state.json",
            executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
            headless: true,
            rowTimeoutMs: 8_000,
          }).handle(ctx);
        });
        batches.push({ batch: batchNo, phrases: batch.length, status: "done" });
      } catch (error) {
        batches.push({ batch: batchNo, phrases: batch.length, status: "failed", error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
      const count = await handle.withSystem(() => handle.db.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM wordstat_results WHERE project_id = ${PROJECT_ID}
      `));
      console.log(JSON.stringify({ stage: "batch-done", batch: batchNo, storedRows: count.rows[0]?.count ?? 0 }));
      writeFileSync(OUT, JSON.stringify({ phrases: phrases.length, batches, storedRows: count.rows[0]?.count ?? 0 }, null, 2));
    }
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
