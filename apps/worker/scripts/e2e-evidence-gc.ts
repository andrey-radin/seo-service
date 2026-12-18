/**
 * E2E-смоук evidence_gc (§7.6) на реальной БД и реальном каталоге evidence.
 *
 * Запуск (worker уже работает в service-lane):
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-evidence-gc.ts \
 *     --user <uuid> --workspace <uuid> [--dry true] [--limit 100]
 *
 * Ставит run с unit-джобой evidence_gc, ждёт терминального статуса и печатает
 * manifest.evidenceGc. Истёкшие строки и файлы готовятся отдельно (psql/filesystem):
 * скрипт ничего не выдумывает и не подменяет retention.
 */
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { createDb, enqueueRun, getRunJobContext } from "@seo/db";

loadRuntimeDotEnv(defaultDotEnvPaths());

const TERMINAL = new Set(["done", "failed", "partial", "cancelled"]);

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const inline = process.argv.find((value) => value.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  return fallback;
}

function numArg(name: string): number | undefined {
  const value = arg(name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const userId = arg("user") ?? process.env.E2E_USER_ID;
  const workspaceId = arg("workspace") ?? process.env.E2E_WORKSPACE_ID;
  if (!userId || !workspaceId) {
    throw new Error("нужны --user и --workspace (или E2E_USER_ID/E2E_WORKSPACE_ID)");
  }
  const timeoutSec = Number(arg("timeout", "120"));
  const dryRun = arg("dry") === "true" || arg("dry") === "1";
  const limit = numArg("limit");
  const maxBytes = numArg("max-bytes");

  const payload: Record<string, unknown> = { dryRun };
  if (limit !== undefined) payload.limit = limit;
  if (maxBytes !== undefined) payload.maxBytes = maxBytes;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL не задан (.env)");
  const handle = createDb(databaseUrl);
  const db = handle.db;

  try {
    const enqueued = await enqueueRun(
      db,
      { userId, workspaceId, role: "admin" },
      {
        kind: "tool",
        toolId: "evidence_gc",
        initiatedBy: userId,
        manifest: { inputParams: payload },
        units: [
          {
            kind: "evidence_gc",
            payload,
            laneContext: {},
            costEstimate: 0,
            costUsdEstimate: 0,
          },
        ],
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
      await sleep(1500);
    }

    const run = await getRunJobContext(db, enqueued.runId);
    const manifest = (run?.manifest ?? {}) as Record<string, unknown>;
    process.stdout.write(
      `${JSON.stringify(
        {
          stage: "finished",
          runId: enqueued.runId,
          status,
          evidenceGc: manifest.evidenceGc ?? null,
        },
        null,
        2,
      )}\n`,
    );

    if (status !== "done") throw new Error(`run завершился со статусом ${status}`);
    if (!manifest.evidenceGc) throw new Error("manifest.evidenceGc пуст");
  } finally {
    await handle.close();
  }
}

main().catch((error) => {
  process.stderr.write(
    `e2e failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
  );
  process.exit(1);
});
