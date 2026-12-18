import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
  const dir = mkdtempSync(join(tmpdir(), "report-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("createReportHandler", () => {
  it("сохраняет реальный период DOCX и ключ недели по Москве на границе года", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "report_render", reportsDir: tempReportsDir(), payload: { reportKind: "weekly_digest", projectId: "p" },
    });
    await createReportHandler(store, { now: () => new Date("2027-01-03T21:15:00Z") }).handle(ctx);
    expect(state.reports).toMatchObject([{ template: "weekly_digest", format: "docx" }]);
    const xml = readZipText(readFileSync(state.reports[0]!.path!)).get("word/document.xml");
    expect(xml).toContain("2026-12-28 – 2027-01-04");
    expect(state.emittedNotifications).toMatchObject([{
      deliveryDedupeKey: "weekly_digest:p:2027-W01", entityType: "report", bodyRu: expect.stringContaining("2026-12-28 – 2027-01-04"),
    }]);
    expect(state.manifests.get(job.runId)?.reportPeriod).toEqual({ from: "2026-12-28", to: "2027-01-04" });
  });

  it("не уведомляет о готовности дайджеста, если не удалось зарегистрировать отчёт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render", reportsDir: tempReportsDir(), payload: { reportKind: "weekly_digest", projectId: "p" },
    });
    store.replaceReport = async () => { throw new Error("failed to save report"); };
    await expect(createReportHandler(store).handle(ctx)).rejects.toThrow("failed to save report");
    expect(state.emittedNotifications).toEqual([]);
  });

  it("при сбое записи периода не заменяет ранее доступный DOCX новым отчётом", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render", reportsDir: tempReportsDir(), payload: { reportKind: "weekly_digest", projectId: "p" },
    });
    await createReportHandler(store, { now: () => new Date("2026-10-20T10:00Z") }).handle(ctx);
    const oldReport = state.reports[0];
    store.updateRunManifest = async () => { throw new Error("period unavailable"); };
    await expect(createReportHandler(store, { now: () => new Date("2026-10-21T10:00Z") }).handle(ctx)).rejects.toThrow("period unavailable");
    expect(state.reports).toEqual([oldReport]);
    expect(state.emittedNotifications).toHaveLength(1);
  });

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

  it("аудит конкурентов: раздел по данным проекта (SoV/близость), без данных — честная пометка", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    state.findings = [];

    const { ctx, job } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "quick_audit" },
      reportsDir,
      manifest: {
        competitors: {
          ourDomain: "site.test",
          queries: 4,
          queriesChecked: 3,
          unavailable: 1,
          candidates: [
            {
              domain: "rival.test",
              queriesSeen: 3,
              top3Count: 2,
              top10Count: 3,
              sov: 0.42,
              closeness: 0.21,
              coVisibility: 0.33,
              directCompetitor: true,
            },
          ],
          tracked: [{ domain: "tracked.test", name: "Ривал", siteType: "commercial" }],
          notes: ["выдача недоступна по 1 из 4 фраз"],
        },
      },
    });

    await createReportHandler(store).handle(ctx);

    const summary = readFileSync(join(reportsDir, job.runId, "quick_audit-summary.md"), "utf8");
    expect(summary).toContain("## Конкуренты");
    expect(summary).toContain("Наш домен: **site.test**");
    expect(summary).toContain("rival.test");
    expect(summary).toContain("42%");
    expect(summary).toContain("21%");
    expect(summary).toContain("33%");
    expect(summary).toContain("tracked.test");
    expect(summary).toContain("выдача недоступна по 1 из 4 фраз");

    // конкурентный аудит не выполнялся — честная пометка, а не пустая таблица
    const noData = tempReportsDir();
    const { store: storeNoData, state: stateNoData } = createMemoryStore();
    seedPage(stateNoData, { url: "https://site.test/" });
    const { ctx: ctxNoData } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "quick_audit" },
      reportsDir: noData,
    });
    await createReportHandler(storeNoData).handle(ctxNoData);
    const summaryNoData = readFileSync(join(noData, ctxNoData.job.runId, "quick_audit-summary.md"), "utf8");
    expect(summaryNoData).toContain("_Конкурентный аудит не выполнялся");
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

describe("createReportHandler: monitoring (F-T2-20)", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";

  function snapshot() {
    return {
      generatedAt: "2026-03-31T12:00:00.000Z",
      projectId: PROJECT,
      periodDays: 7,
      from: "2026-03-24",
      to: "2026-03-31",
      positions: {
        total: 1,
        found: 1,
        improved: 1,
        worsened: 0,
        lines: [
          {
            phrase: "seo агентство",
            engine: "yandex",
            region: "213",
            device: "desktop",
            date: "2026-03-31",
            position: 3,
            previousDate: "2026-03-24",
            previousPosition: 5,
            status: "found",
            rankingUrl: "https://SEO-center/seo",
          },
        ],
      },
      traffic: {
        days: 1,
        sessions: 100,
        users: 90,
        bySource: [{ source: "metrika", sessions: 100, users: 90 }],
        rows: [
          {
            date: "2026-03-31",
            source: "metrika",
            channel: "organic",
            sessions: 100,
            users: 90,
          },
        ],
      },
      webmaster: {
        days: 1,
        impressions: 1_000,
        clicks: 100,
        ctr: 0.1,
        rows: [{ date: "2026-03-31", impressions: 1_000, clicks: 100 }],
      },
      index: {
        source: "webmaster",
        urlCount: 1,
        indexed: 1,
        notIndexed: 0,
        unknown: 0,
        rows: [
          {
            url: "https://SEO-center/",
            source: "webmaster",
            status: "indexed",
            approximate: false,
            error: null,
          },
        ],
      },
      filters: {
        checks: 1,
        verdicts: [{ verdict: "рисков не найдено", count: 1 }],
        entries: [
          {
            url: "https://SEO-center/",
            verdict: "рисков не найдено",
            confidence: 80,
            checkedAt: "2026-03-30T10:00:00.000Z",
            signals: ["traffic_drop"],
          },
        ],
      },
      neuro: [
        {
          engine: "yandex",
          date: "2026-03-31",
          promptsChecked: 5,
          mentionRate: 0.4,
          citationRate: 0.2,
          geoRank: 40,
        },
      ],
      sources: {
        serp: { queries: 1, unavailable: 0 },
        trafficSync: { status: "unavailable", notes: [] },
      },
      notes: [],
    };
  }

  it("рисует XLSX/CSV/Markdown по снапшоту агрегата", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "report_render",
      reportsDir,
      manifest: { monitoring: snapshot() },
      payload: { reportKind: "monitoring", projectId: PROJECT },
    });

    await createReportHandler(store).handle(ctx);

    const summaryPath = join(reportsDir, job.runId, "monitoring-summary.md");
    const positionsPath = join(reportsDir, job.runId, "monitoring-positions.csv");
    const workbookPath = join(reportsDir, job.runId, "monitoring.xlsx");
    expect(existsSync(summaryPath)).toBe(true);
    expect(existsSync(positionsPath)).toBe(true);
    expect(existsSync(workbookPath)).toBe(true);

    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("# Мониторинг");
    expect(summary).toContain("| Фраз с позициями | 1 |");
    expect(summary).toContain("metrika: 100 визитов / 90 польз.");
    expect(summary).toContain("| seo агентство | yandex | 3 | 5 | +2 |");
    expect(summary).toContain("рисков не найдено: 1");
    expect(summary).toContain("| yandex | 2026-03-31 | 40.0% | 20.0% | 40 |");

    const csv = readFileSync(positionsPath, "utf8");
    expect(csv.split("\r\n").filter((line) => line.length > 0)).toHaveLength(2);

    expect(state.reports.find((report) => report.template === "monitoring")?.format).toBe("xlsx");
    expect(
      state.reports.find((report) => report.template === "monitoring_positions")?.format,
    ).toBe("csv");
  });

  it("без снапшота агрегата отчёт не выдумывает данные", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "monitoring", projectId: PROJECT },
    });
    await expect(createReportHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });
});

describe("createReportHandler: seo_tags (F-T2-21)", () => {
  function seoTagsManifest() {
    return {
      checkedAt: "2026-03-31T12:00:00.000Z",
      urlCount: 2,
      checked: 2,
      failed: 0,
      findingsCount: 1,
      rows: [
        {
          url: "https://SEO-center/",
          finalUrl: "https://SEO-center/",
          status: 200,
          title: "SEO-агентство",
          titlePx: 120,
          description: "Продвижение сайтов",
          descriptionPx: 180,
          h1: ["SEO-агентство"],
          h1Count: 1,
          issues: [],
          error: null,
        },
        {
          url: "https://SEO-center/seo",
          finalUrl: "https://SEO-center/seo",
          status: 200,
          title: "SEO-агентство",
          titlePx: 120,
          description: null,
          descriptionPx: null,
          h1: [],
          h1Count: 0,
          issues: ["title_duplicate", "h1_missing"],
          error: null,
        },
      ],
      duplicates: {
        titles: [
          { value: "SEO-агентство", count: 2, urls: ["https://SEO-center/", "https://SEO-center/seo"] },
        ],
        descriptions: [],
      },
      generation: { enabled: false, template: null, note: null, rows: [] },
      notes: [],
    };
  }

  it("строит таблицу тегов TOP-URL, дубликаты и находки", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "report_render",
      reportsDir,
      manifest: {
        seoTags: seoTagsManifest(),
        findings: [],
      },
      payload: { reportKind: "seo_tags", projectId: "11111111-1111-4111-8111-111111111111" },
    });

    await createReportHandler(store).handle(ctx);

    const summaryPath = join(reportsDir, job.runId, "seo_tags-summary.md");
    const csvPath = join(reportsDir, job.runId, "seo_tags.csv");
    const workbookPath = join(reportsDir, job.runId, "seo_tags.xlsx");
    expect(existsSync(summaryPath)).toBe(true);
    expect(existsSync(csvPath)).toBe(true);
    expect(existsSync(workbookPath)).toBe(true);

    const summary = readFileSync(summaryPath, "utf8");
    expect(summary).toContain("# SEO-теги по запросу");
    expect(summary).toContain("- URL в выдаче: 2");
    expect(summary).toContain("- Дубликатов Title: 1");
    expect(summary).toContain("title_duplicate; h1_missing");

    const csv = readFileSync(csvPath, "utf8");
    expect(csv).toContain("title_duplicate; h1_missing");
    expect(csv.split("\r\n").filter((line) => line.length > 0)).toHaveLength(3);

    expect(state.reports.find((report) => report.template === "seo_tags")?.format).toBe("xlsx");
    expect(state.reports.find((report) => report.template === "seo_tags_csv")?.format).toBe("csv");
  });

  it("пустая выдача SERP — честная пометка, а не «всё хорошо»", async () => {
    const reportsDir = tempReportsDir();
    const { store } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "report_render",
      reportsDir,
      manifest: {
        seoTags: {
          checkedAt: "2026-03-31T12:00:00.000Z",
          urlCount: 0,
          checked: 0,
          failed: 0,
          rows: [],
          findingsCount: 0,
          duplicates: { titles: [], descriptions: [] },
          generation: { enabled: false, template: null, note: null, rows: [] },
          notes: ["SERP-шаг «serp» не дал URL — теги не проверялись"],
        },
      },
      payload: { reportKind: "seo_tags" },
    });

    await createReportHandler(store).handle(ctx);

    const summary = readFileSync(join(reportsDir, job.runId, "seo_tags-summary.md"), "utf8");
    expect(summary).toContain("URL для проверки не найдено");
    expect(summary).toContain("SERP-шаг «serp» не дал URL");
  });

  it("без данных SEO-тегов отчёт не строится", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "report_render",
      payload: { reportKind: "seo_tags" },
    });
    await expect(createReportHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });
});
