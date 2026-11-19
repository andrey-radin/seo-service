/**
 * E2E-смоук F-T1-16: ai_bot_access на реальном сайте.
 *
 * Запуск (worker уже работает в service-lane):
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-ai-bot-access.ts \
 *     --url https://www.postgresql.org/ --user <uuid> --workspace <uuid>
 *
 * Ставит tool_run ai_bot_access, ждёт терминального статуса run и печатает
 * runs.manifest.aiBotAccess (боты, robots-правила, llms.txt).
 */
import { defaultDotEnvPaths, loadDotEnv } from "@seo/shared";
import { buildToolUnits } from "@seo/tools";
import { createDb, enqueueRun, getRunJobContext } from "@seo/db";

loadDotEnv(defaultDotEnvPaths());

const TERMINAL = new Set(["done", "failed", "partial", "cancelled"]);

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const inline = process.argv.find((value) => value.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  return fallback;
}

function flag(name: string, fallback: boolean): boolean {
  const value = arg(name);
  if (value === undefined) return fallback;
  return value === "true" || value === "1";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const url = arg("url") ?? "https://example.com/";
  const userId = arg("user") ?? process.env.E2E_USER_ID;
  const workspaceId = arg("workspace") ?? process.env.E2E_WORKSPACE_ID;
  const timeoutSec = Number(arg("timeout", "120"));
  const checkLlmsTxt = flag("llms", true);
  const fetchWithBotUa = flag("probe", false);

  if (!userId || !workspaceId) {
    throw new Error("нужны --user <uuid> и --workspace <uuid> (или E2E_USER_ID/E2E_WORKSPACE_ID)");
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL не задан (.env)");
  const handle = createDb(databaseUrl);
  const db = handle.db;

  try {
    const plan = buildToolUnits(
      "ai_bot_access",
      { url, checkLlmsTxt, fetchWithBotUa },
      { projectId: null, region: "213", device: "desktop" },
    );

    const enqueued = await enqueueRun(
      db,
      { userId, workspaceId, role: "admin" },
      {
        kind: "tool",
        toolId: "ai_bot_access",
        initiatedBy: userId,
        manifest: { inputParams: { url, checkLlmsTxt, fetchWithBotUa } },
        units: plan.units,
      },
      {
        dailyCreditLimit: 10_000,
        cloudSearchAvailable: false,
        adminCreditOverride: true,
      },
    );

    process.stdout.write(
      `${JSON.stringify({ stage: "enqueued", runId: enqueued.runId, units: enqueued.unitCount })}\n`,
    );

    const deadline = Date.now() + timeoutSec * 1000;
    let status = "queued";
    while (Date.now() < deadline) {
      const run = await getRunJobContext(db, enqueued.runId);
      status = run?.status ?? "missing";
      if (TERMINAL.has(status)) break;
      await sleep(2000);
    }

    const run = await getRunJobContext(db, enqueued.runId);
    const report = run?.manifest.aiBotAccess ?? null;

    process.stdout.write(
      `${JSON.stringify({ stage: "finished", runId: enqueued.runId, status, aiBotAccess: report }, null, 2)}\n`,
    );

    if (status !== "done") {
      throw new Error(`run завершился со статусом ${status}`);
    }
    if (!report) throw new Error("manifest.aiBotAccess пуст");
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `e2e failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
