/**
 * E2E-смоук вертикального среза F3: quick_audit на реальном сайте.
 *
 * Запуск (worker уже работает в service-lane):
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-quick-audit.ts \
 *     --url https://example.com --limit 20 \
 *     --user <uuid> --workspace <uuid>
 *
 * Ставит pipeline_orchestrator через enqueueRun, ждёт терминального статуса
 * run и печатает фактические строки crawl_pages/crawl_links/findings/scores/reports.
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
  const userId = arg("user") ?? process.env.E2E_USER_ID;
  const workspaceId = arg("workspace") ?? process.env.E2E_WORKSPACE_ID;
  const timeoutSec = Number(arg("timeout", "180"));
  const renderJs = arg("renderJs", "false") === "true";

  if (!userId || !workspaceId) {
    throw new Error("нужны --user <uuid> и --workspace <uuid> (или E2E_USER_ID/E2E_WORKSPACE_ID)");
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL не задан (.env)");
  const handle = createDb(databaseUrl);
  const db = handle.db;

  try {
    const plan = buildToolUnits(
      "quick_audit",
      { url, limit, region: "213", renderJs },
      { projectId: null, region: "213", device: "desktop" },
    );

    const enqueued = await handle.withWorkspace(workspaceId, () =>
      enqueueRun(
        db,
        { userId, workspaceId, role: "admin" },
        {
          kind: "tool",
          toolId: "quick_audit",
          initiatedBy: userId,
          manifest: { region: "213", inputParams: { url, limit } },
          units: plan.units,
        },
        {
          dailyCreditLimit: 10_000,
          cloudSearchAvailable: false,
          adminCreditOverride: true,
        },
      ),
    );

    process.stdout.write(
      `${JSON.stringify({
        stage: "enqueued",
        runId: enqueued.runId,
        units: enqueued.unitCount,
        creditsReserved: enqueued.creditsReserved,
      })}\n`,
    );

    const deadline = Date.now() + timeoutSec * 1000;
    let status = "queued";
    while (Date.now() < deadline) {
      const run = await handle.withWorkspace(workspaceId, () => getRunJobContext(db, enqueued.runId));
      status = run?.status ?? "missing";
      if (TERMINAL.has(status)) break;
      await sleep(2000);
    }

    const { run, pages, findings, reports, score, links } = await handle.withWorkspace(
      workspaceId,
      async () => {
        const run = await getRunJobContext(db, enqueued.runId);
        const pages = await listCrawlPages(db, enqueued.runId);
        const findings = await listFindings(db, enqueued.runId);
        const reports = await listReports(db, enqueued.runId);
        const score = await getScore(db, enqueued.runId, "seo");
        const links = await countCrawlLinks(db, enqueued.runId);
        return { run, pages, findings, reports, score, links };
      },
    );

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
      sitemap: run?.manifest.sitemap ?? null,
      pageSamples: pages.slice(0, 5).map((page) => ({
        url: page.url,
        status: page.status,
        depth: page.depth,
        title: page.meta.title ?? null,
      })),
      findingSamples: findings.slice(0, 5).map((finding) => ({
        rule: finding.ruleId,
        severity: finding.severity,
        url: finding.url,
      })),
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

    if (status !== "done") {
      throw new Error(`run завершился со статусом ${status}`);
    }
    if (pages.length === 0) throw new Error("crawl_pages пуст");
    if (reports.length === 0) throw new Error("reports пуст");
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`e2e failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
