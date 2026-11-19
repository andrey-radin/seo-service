import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";
import { createReportHandler } from "./report";

const dirs: string[] = [];

function tempReportsDir(): string {
  const dir = join("C:/Temp/opencode", `report-test-${Math.random().toString(36).slice(2, 10)}`);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("createReportHandler", () => {
  it("пишет CSV страниц и находок + Markdown-сводку и регистрирует отчёты", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    seedPage(state, {
      url: "https://site.test/",
      meta: { title: "Главная", wordCount: 500, h1Count: 1, descriptionChars: 120, ttfbMs: 42 },
    });
    seedPage(state, {
      url: "https://site.test/about",
      status: 404,
      meta: { title: "Нет", wordCount: 0 },
    });
    state.findings = [
      {
        id: "f1",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/about",
        evidenceRefs: ["e1"],
        data: { message: "Нет H1", count: 1 },
      },
      {
        id: "f2",
        ruleId: "thin_content",
        severity: "warning",
        url: "https://site.test/about",
        evidenceRefs: [],
        data: { message: "Мало текста" },
      },
    ];
    state.scores = [
      {
        kind: "seo",
        scope: "site",
        url: null,
        value: 63.5,
        breakdown: {
          crawlablePages: 2,
          entries: [
            {
              ruleId: "h1_missing",
              severity: "critical",
              affected: 1,
              coverage: 0.5,
              targetCoverage: 0.1,
              penalty: 30,
              weight: 30,
            },
          ],
        },
        scoringVersion: "1.0.0",
      },
    ];

    const { ctx, job } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "quick_audit" },
      reportsDir,
      manifest: {
        sitemap: {
          origin: "https://site.test",
          found: true,
          urlCount: 3,
          crawledCount: 2,
          inBoth: 1,
          onlyInSitemap: 2,
          onlyInCrawl: 1,
        },
      },
    });

    const handler = createReportHandler(store);
    const result = await handler.handle(ctx);

    expect(result?.completeness).toBe(1);

    const runDir = join(reportsDir, job.runId);
    const pagesPath = join(runDir, "quick_audit-pages.csv");
    const findingsPath = join(runDir, "quick_audit-findings.csv");
    const summaryPath = join(runDir, "quick_audit-summary.md");
    for (const path of [pagesPath, findingsPath, summaryPath]) {
      expect(existsSync(path)).toBe(true);
    }

    const pagesCsv = readFileSync(pagesPath, "utf8");
    expect(pagesCsv).toContain("url,final_url,status,depth,title");
    expect(pagesCsv).toContain("https://site.test/");
    expect(pagesCsv).toContain("404");

    const findingsCsv = readFileSync(findingsPath, "utf8");
    expect(findingsCsv).toContain("rule_id,severity,url,message,data");
    expect(findingsCsv).toContain("h1_missing");

    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("Быстрый аудит: site.test");
    expect(summary).toContain("63.5");
    expect(summary).toContain("только в sitemap: 2");

    expect(state.reports).toHaveLength(2);
    expect(state.reports.map((report) => report.template).sort()).toEqual([
      "quick_audit_findings",
      "quick_audit_pages",
    ]);
    expect(state.reports.every((report) => report.format === "csv")).toBe(true);
    expect(state.reports.every((report) => report.path !== null)).toBe(true);

    // §5.8: находка с evidence попала в связи отчёта, страница без evidence — нет.
    expect(state.reportEvidenceRefs).toEqual([
      expect.objectContaining({ sha256: "e1", section: "findings" }),
    ]);
  });

  it("связывает evidence страниц и находок с соответствующими отчётами", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/", evidenceRef: "sha-page" });
    state.findings = [
      {
        id: "f1",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/",
        evidenceRefs: ["sha-page", "sha-extra"],
        data: { message: "Нет H1" },
      },
    ];

    const { ctx } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "quick_audit" },
      reportsDir,
    });

    await createReportHandler(store).handle(ctx);

    const bySection = (section: string) =>
      state.reportEvidenceRefs.filter((ref) => ref.section === section).map((ref) => ref.sha256);
    expect(bySection("pages")).toEqual(["sha-page"]);
    expect(bySection("findings").sort()).toEqual(["sha-extra", "sha-page"]);
    // Флаг evidence_complete руками не выставляется: в БД его считают триггеры §5.8.
    expect(state.reports.every((report) => report.evidenceComplete === false)).toBe(true);
  });

  it("без данных краула отчёт не строится", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "report_render", payload: {} });
    const handler = createReportHandler(store);
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("неизвестный шаблон отвергается", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "neuro_report" },
    });
    const handler = createReportHandler(store);
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
