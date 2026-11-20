import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";
import { createReportHandler } from "./report";

const dirs: string[] = [];

/** Разбор ZIP по central directory — тесту достаточно текстовых частей. */
function readZipText(buffer: Buffer): Map<string, string> {
  const endOffset = buffer.length - 22;
  expect(buffer.readUInt32LE(endOffset)).toBe(0x06054b50);
  const count = buffer.readUInt16LE(endOffset + 10);
  let cursor = buffer.readUInt32LE(endOffset + 16);
  const entries = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.set(
      name,
      inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize)).toString("utf8"),
    );
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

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

  it("full_diagnostics дополнительно пишет XLSX-книгу со сводкой, TO DO и LLM", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    seedPage(state, {
      url: "https://site.test/",
      meta: { title: "Главная", wordCount: 300 },
    });
    state.findings = [
      {
        id: "f1",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/",
        evidenceRefs: [],
        data: { message: "Нет H1" },
      },
    ];
    state.scores = [
      {
        kind: "seo",
        scope: "site",
        url: null,
        value: 70,
        breakdown: {
          crawlablePages: 1,
          entries: [
            {
              ruleId: "h1_missing",
              severity: "critical",
              affected: 1,
              coverage: 1,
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
      payload: { reportKind: "full_diagnostics" },
      reportsDir,
      manifest: {
        todo: {
          host: "site.test",
          totalFindings: 1,
          persisted: 1,
          checkedAt: "2026-01-01T00:00:00.000Z",
          tasks: [
            {
              taskKey: "k1",
              ruleId: "h1_missing",
              severity: "critical",
              scope: "site",
              scopeRef: "site.test",
              titleRu: "Нет H1",
              affected: ["https://site.test/"],
              impact: 8,
              effort: 2,
              priority: 70,
            },
          ],
        },
        llm: {
          status: "unavailable",
          model: null,
          narrative: null,
          usage: null,
          costUsd: null,
          reason: "нет ключа LLM",
          generatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    });

    await createReportHandler(store).handle(ctx);

    const xlsxPath = join(reportsDir, job.runId, "full_diagnostics.xlsx");
    expect(existsSync(xlsxPath)).toBe(true);
    const parts = readZipText(readFileSync(xlsxPath));
    expect(parts.get("xl/workbook.xml")).toContain("TO DO");
    expect(parts.get("xl/workbook.xml")).toContain("Скоры");
    expect(parts.get("xl/worksheets/sheet1.xml")).toContain("нет ключа LLM");
    expect(parts.get("xl/worksheets/sheet5.xml")).toContain("Нет H1");

    const workbook = state.reports.find(
      (report) => report.template === "full_diagnostics_workbook",
    );
    expect(workbook?.format).toBe("xlsx");
    expect(state.reports.filter((report) => report.format === "csv")).toHaveLength(2);

    const summary = readFileSync(join(reportsDir, job.runId, "full_diagnostics-summary.md"), "utf8");
    expect(summary).toContain("LLM-нарратив недоступен");
    expect(summary).toContain("Нет H1");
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

describe("createReportHandler: neuro_monitoring (F-T2-19)", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";

  function metricRow(
    overrides: Partial<{
      id: string;
      engine: string;
      date: string;
      promptsChecked: number;
      mentionRate: number | null;
      citationRate: number | null;
      geoRank: number | null;
      baseSize: number;
    }> = {},
  ) {
    return {
      id: overrides.id ?? `row-${overrides.engine ?? "yandex"}-${overrides.date ?? "2026-03-31"}`,
      projectId: PROJECT,
      setId: "set-1",
      engine: overrides.engine ?? "yandex",
      date: overrides.date ?? "2026-03-31",
      promptsChecked: overrides.promptsChecked ?? 4,
      mentionRate: overrides.mentionRate === undefined ? 0.5 : overrides.mentionRate,
      citationRate: overrides.citationRate === undefined ? 0.25 : overrides.citationRate,
      avgSourcePosition: 2,
      sov: 0.3,
      sovTracked: 0.3,
      geoRank: overrides.geoRank === undefined ? 40 : overrides.geoRank,
      baseSize: overrides.baseSize ?? 120,
      breakdown: {},
      trackedSetHash: "aaaa",
    };
  }

  it("строит отчёт из агрегатов базы, без данных краула", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    state.neuroMetrics.push(
      metricRow({ date: "2026-03-30", mentionRate: 0.25, geoRank: 30 }),
      metricRow({ date: "2026-03-31", mentionRate: 0.5, geoRank: 40 }),
      metricRow({ engine: "perplexity", date: "2026-03-31", mentionRate: null, geoRank: 40 }),
    );

    const { ctx, job } = createTestContext({
      kind: "report_render",
      reportsDir,
      manifest: {
        neuroMetrics: {
          notes: ["метрики по нашей базе проверок, 120 строк (§13.5)"],
          sets: [
            {
              setName: "Основной",
              dynamics: [
                { engine: "yandex", mentionRateDelta: 0.25, citationRateDelta: 0, geoRankDelta: 10 },
              ],
            },
          ],
        },
      },
      payload: { reportKind: "neuro_monitoring", projectId: PROJECT },
    });

    await createReportHandler(store, { now: () => new Date("2026-04-01T00:00:00.000Z") }).handle(ctx);

    const metricsPath = join(reportsDir, job.runId, "neuro_monitoring-metrics.csv");
    const summaryPath = join(reportsDir, job.runId, "neuro_monitoring-summary.md");
    expect(existsSync(metricsPath)).toBe(true);
    expect(existsSync(summaryPath)).toBe(true);

    const csv = readFileSync(metricsPath, "utf8");
    expect(csv).toContain("mention_rate");
    expect(csv.split("\r\n").filter((line) => line.length > 0)).toHaveLength(4);

    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("# Нейро-видимость");
    expect(summary).toContain("GEO Rank");
    expect(summary).toContain("| yandex | 2026-03-31 | 4 | 50.0% |");
    expect(summary).toContain("| perplexity | 2026-03-31 | 4 | н/д |");
    expect(summary).toContain("метрики по нашей базе проверок");
    expect(summary).toContain("| Основной | yandex | +0.25 | 0 | +10 |");

    const registered = state.reports.find((report) => report.template === "neuro_monitoring_metrics");
    expect(registered).toMatchObject({ format: "csv", runId: job.runId, path: metricsPath });
  });

  it("пустая база даёт честную пометку, а не нули", async () => {
    const reportsDir = tempReportsDir();
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render",
      reportsDir,
      payload: { reportKind: "neuro_monitoring", projectId: PROJECT },
    });

    await createReportHandler(store, { now: () => new Date("2026-04-01T00:00:00.000Z") }).handle(ctx);

    const summary = readFileSync(
      join(reportsDir, ctx.job.runId, "neuro_monitoring-summary.md"),
      "utf8",
    );
    expect(summary).toContain("данных для метрик нет");
  });

  it("без projectId отчёт не строится", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "neuro_monitoring" },
    });
    await expect(createReportHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });
});
