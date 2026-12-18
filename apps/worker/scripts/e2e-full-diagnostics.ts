/**
 * E2E-смоук F-T2-14: полная диагностика на реальном сайте.
 *
 * Запуск (worker уже работает в service-lane):
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-full-diagnostics.ts \
 *     --url https://www.postgresql.org/ --limit 20 \
 *     --project <uuid> --user <uuid> --workspace <uuid>
 *
 * Ставит pipeline_orchestrator через enqueueRun, ждёт терминального статуса
 * run и печатает строки crawl_pages/findings/scores/reports/todo_tasks плюс
 * manifest-срезы шагов checks/integrations/llm.
 */
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { buildToolUnits } from "@seo/tools";
import {
  countCrawlLinks,
  createDb,
  enqueueRun,
  getRunJobContext,
  getScore,
  listCrawlPages,
  listFindings,
  listReports,
  listTodoTasks,
} from "@seo/db";

loadRuntimeDotEnv(defaultDotEnvPaths());

const TERMINAL = new Set(["done", "failed", "partial", "cancelled"]);

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const inline = process.argv.find((value) => value.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  return fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const url = arg("url") ?? "https://example.com/";
  const limit = Number(arg("limit", "20"));
  const region = arg("region", "213") ?? "213";
  const userId = arg("user") ?? process.env.E2E_USER_ID;
  const workspaceId = arg("workspace") ?? process.env.E2E_WORKSPACE_ID;
  const projectId = arg("project") ?? process.env.E2E_PROJECT_ID;
  const timeoutSec = Number(arg("timeout", "600"));

  if (!userId || !workspaceId) {
    throw new Error("нужны --user <uuid> и --workspace <uuid> (или E2E_USER_ID/E2E_WORKSPACE_ID)");
  }
  if (!projectId) {
    throw new Error("нужен --project <uuid> (или E2E_PROJECT_ID)");
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL не задан (.env)");
  const handle = createDb(databaseUrl);
  const db = handle.db;

  try {
    const plan = buildToolUnits(
      "full_diagnostics",
      { projectId, url, limit, region },
      { projectId, region, device: "desktop" },
    );

    const enqueued = await enqueueRun(
      db,
      { userId, workspaceId, role: "admin" },
      {
        kind: "tool",
        toolId: "full_diagnostics",
        projectId,
        initiatedBy: userId,
        manifest: { region, inputParams: { url, limit } },
        units: plan.units,
      },
      {
        dailyCreditLimit: 10_000,
        cloudSearchAvailable: false,
        adminCreditOverride: true,
      },
    );

    process.stdout.write(
      `${JSON.stringify({
        stage: "enqueued",
        runId: enqueued.runId,
        units: enqueued.unitCount,
        creditsReserved: enqueued.creditsReserved,
        unitKinds: plan.units.map((unit) => unit.kind),
      })}\n`,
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
    const manifest = run?.manifest ?? {};
    const pages = await listCrawlPages(db, enqueued.runId);
    const findings = await listFindings(db, enqueued.runId);
    const reports = await listReports(db, enqueued.runId);
    const score = await getScore(db, enqueued.runId, "seo");
    const links = await countCrawlLinks(db, enqueued.runId);
    const todo = await listTodoTasks(db, projectId);

    const summary = {
      stage: "finished",
      runId: enqueued.runId,
      status,
      pages: pages.length,
      links,
      findings: findings.length,
      score: score?.value ?? null,
      scoringVersion: score?.scoringVersion ?? null,
      reports: reports.map((report) => ({
        template: report.template,
        format: report.format,
        path: report.path,
        evidenceComplete: report.evidenceComplete,
      })),
      techChecks: manifest.techChecks ?? null,
      integrations: manifest.integrations ?? null,
      llm: manifest.llm ?? null,
      todo: {
        manifestTasks: Array.isArray((manifest.todo as { tasks?: unknown })?.tasks)
          ? ((manifest.todo as { tasks: unknown[] }).tasks.length)
          : null,
        dbRows: todo.length,
        samples: todo.slice(0, 5).map((task) => ({
          ruleId: task.ruleId,
          scope: task.scope,
          priority: task.priority,
          status: task.status,
        })),
      },
      sitemap: manifest.sitemap ?? null,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

    if (status !== "done") {
      throw new Error(`run завершился со статусом ${status}`);
    }
    if (pages.length === 0) throw new Error("crawl_pages пуст");
    if (reports.length === 0) throw new Error("reports пуст");
    if (!reports.some((report) => report.format === "xlsx")) {
      throw new Error("xlsx-отчёт не создан");
    }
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
