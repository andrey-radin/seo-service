import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CrawlPageRow, FindingRow, ScoreRow } from "@seo/db";
import { JobError } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * report_render (§16): собирает артефакты прогона из БД.
 *
 * Формат F3 — CSV (единственный машинный формат, который schema §5.2 разрешает
 * без внешних генераторов) + человекочитаемый Markdown рядом на диске.
 * DOCX/XLSX/PDF появятся отдельным шагом: reports.format это допускает.
 */

const SUPPORTED_KINDS = new Set(["quick_audit", "full_diagnostics"]);

function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildCsv(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function metaString(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function metaNumber(meta: Record<string, unknown>, key: string): number | null {
  const value = meta[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function findingMessage(finding: FindingRow): string {
  const message = finding.data.message;
  return typeof message === "string" ? message : "";
}

function findingData(finding: FindingRow): string {
  const { message: _message, ...rest } = finding.data;
  return JSON.stringify(rest);
}

function severityRank(severity: string): number {
  if (severity === "critical") return 0;
  if (severity === "warning") return 1;
  return 2;
}

interface ScoreBreakdownEntry {
  ruleId: string;
  severity: string;
  affected: number;
  coverage: number;
  penalty: number;
}

function breakdownEntries(score: ScoreRow | null): ScoreBreakdownEntry[] {
  const raw = score?.breakdown.entries;
  if (!Array.isArray(raw)) return [];
  const entries: ScoreBreakdownEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.ruleId !== "string") continue;
    entries.push({
      ruleId: record.ruleId,
      severity: typeof record.severity === "string" ? record.severity : "info",
      affected: typeof record.affected === "number" ? record.affected : 0,
      coverage: typeof record.coverage === "number" ? record.coverage : 0,
      penalty: typeof record.penalty === "number" ? record.penalty : 0,
    });
  }
  return entries;
}

function pageHost(pages: readonly CrawlPageRow[]): string {
  const first = pages[0];
  if (!first) return "unknown";
  try {
    return new URL(first.url).host;
  } catch {
    return first.url;
  }
}

function sitemapSection(manifest: Record<string, unknown>): string {
  const sitemap = manifest.sitemap;
  if (!sitemap || typeof sitemap !== "object") {
    return "_Sitemap не проверялся._";
  }
  const record = sitemap as Record<string, unknown>;
  const found = record.found === true;
  const number = (key: string): number =>
    typeof record[key] === "number" ? (record[key] as number) : 0;
  const lines = [
    `- найден: ${found ? "да" : "нет"}`,
    `- URL в sitemap: ${number("urlCount")}`,
    `- страниц в крауле: ${number("crawledCount")}`,
    `- совпало: ${number("inBoth")}`,
    `- только в sitemap: ${number("onlyInSitemap")}`,
    `- только в крауле: ${number("onlyInCrawl")}`,
  ];
  return lines.join("\n");
}

function buildSummary(
  reportKind: string,
  host: string,
  pages: readonly CrawlPageRow[],
  findings: readonly FindingRow[],
  score: ScoreRow | null,
  manifest: Record<string, unknown>,
  generatedAt: string,
): string {
  const breakdown = breakdownEntries(score);
  const findingsSorted = [...findings].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || a.ruleId.localeCompare(b.ruleId),
  );

  const pageRows = pages
    .slice(0, 50)
    .map((page) => {
      const title = metaString(page.meta, "title") ?? "—";
      const words = metaNumber(page.meta, "wordCount") ?? 0;
      const ttfb = metaNumber(page.meta, "ttfbMs") ?? 0;
      return `| ${page.url} | ${page.status ?? "—"} | ${title.replace(/\|/g, "\\|")} | ${words} | ${ttfb} |`;
    })
    .join("\n");

  const findingRows = findingsSorted
    .slice(0, 200)
    .map(
      (finding) =>
        `| ${finding.ruleId} | ${finding.severity} | ${finding.url ?? "—"} | ${findingMessage(finding).replace(/\|/g, "\\|")} |`,
    )
    .join("\n");

  const breakdownRows = breakdown
    .map(
      (entry) =>
        `| ${entry.ruleId} | ${entry.severity} | ${entry.affected} | ${(entry.coverage * 100).toFixed(1)}% | ${entry.penalty} |`,
    )
    .join("\n");

  return [
    `# ${reportKind === "full_diagnostics" ? "Полная диагностика" : "Быстрый аудит"}: ${host}`,
    "",
    `Сгенерировано: ${generatedAt}`,
    `SEO-скор: **${score?.value ?? "—"}**${score ? ` (конфиг ${score.scoringVersion})` : ""}`,
    "",
    "## Страницы",
    "",
    `Всего страниц: ${pages.length}.`,
    "",
    "| URL | Статус | Title | Слов | TTFB, мс |",
    "| --- | --- | --- | --- | --- |",
    pageRows || "| — | — | — | — | — |",
    "",
    "## Находки",
    "",
    `Всего находок: ${findings.length}.`,
    "",
    "| Правило | Важность | URL | Сообщение |",
    "| --- | --- | --- | --- |",
    findingRows || "| — | — | — | — |",
    "",
    "## Вклад правил в скор",
    "",
    "| Правило | Важность | Затронуто | Покрытие | Штраф |",
    "| --- | --- | --- | --- | --- |",
    breakdownRows || "| — | — | — | — | — |",
    "",
    "## Sitemap",
    "",
    sitemapSection(manifest),
    "",
  ].join("\n");
}

export function createReportHandler(store: DomainStore): JobHandler {
  return {
    id: "report_render",
    kinds: ["report_render"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const reportKindRaw = ctx.job.payload.reportKind ?? ctx.job.payload.template;
      const reportKind = typeof reportKindRaw === "string" ? reportKindRaw : "quick_audit";
      if (!SUPPORTED_KINDS.has(reportKind)) {
        throw new JobError("validation", `report_render: шаблон ${reportKind} не реализован`);
      }

      const pages = await store.listCrawlPages(ctx.job.runId);
      if (pages.length === 0) {
        throw new JobError("validation", "report_render: нет данных краула для отчёта");
      }

      const findings = await store.listFindings(ctx.job.runId);
      const score = await store.getScore(ctx.job.runId, "seo");
      const run = await ctx.queue.getRun(ctx.job.runId);
      const manifest = run?.manifest ?? {};
      const host = pageHost(pages);
      const generatedAt = new Date().toISOString();

      const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
      mkdirSync(outputDir, { recursive: true });

      const pagesPath = resolve(outputDir, `${reportKind}-pages.csv`);
      const findingsPath = resolve(outputDir, `${reportKind}-findings.csv`);
      const summaryPath = resolve(outputDir, `${reportKind}-summary.md`);

      const pageRows: unknown[][] = [
        [
          "url",
          "final_url",
          "status",
          "depth",
          "title",
          "description_chars",
          "word_count",
          "h1_count",
          "ttfb_ms",
          "content_type",
        ],
        ...pages.map((page) => [
          page.url,
          page.finalUrl ?? "",
          page.status ?? "",
          page.depth,
          metaString(page.meta, "title") ?? "",
          metaNumber(page.meta, "descriptionChars") ?? "",
          metaNumber(page.meta, "wordCount") ?? "",
          metaNumber(page.meta, "h1Count") ?? "",
          metaNumber(page.meta, "ttfbMs") ?? "",
          metaString(page.meta, "contentType") ?? "",
        ]),
      ];

      const findingRows: unknown[][] = [
        ["rule_id", "severity", "url", "message", "data"],
        ...findings.map((finding) => [
          finding.ruleId,
          finding.severity,
          finding.url ?? "",
          findingMessage(finding),
          findingData(finding),
        ]),
      ];

      writeFileSync(pagesPath, buildCsv(pageRows), "utf8");
      writeFileSync(findingsPath, buildCsv(findingRows), "utf8");
      writeFileSync(
        summaryPath,
        buildSummary(reportKind, host, pages, findings, score, manifest, generatedAt),
        "utf8",
      );

      const pagesReportId = await store.replaceReport(ctx.job.runId, {
        template: `${reportKind}_pages`,
        format: "csv",
        path: pagesPath,
        evidenceComplete: false,
      });
      const findingsReportId = await store.replaceReport(ctx.job.runId, {
        template: `${reportKind}_findings`,
        format: "csv",
        path: findingsPath,
        evidenceComplete: false,
      });

      // §5.8: evidence_complete считают триггеры по refs. Здесь только связи:
      // флаг руками не выставляется, иначе он разойдётся с реальным наличием данных.
      const pageRefs = pages
        .map((page) => page.evidenceRef)
        .filter((sha): sha is string => typeof sha === "string" && sha.length > 0)
        .map((sha) => ({ sha256: sha, section: "pages" }));
      const findingRefs = findings
        .flatMap((finding) => finding.evidenceRefs ?? [])
        .filter((sha) => sha.length > 0)
        .map((sha) => ({ sha256: sha, section: "findings" }));
      const pagesLinked = await store.insertReportEvidenceRefs(pagesReportId, pageRefs);
      const findingsLinked = await store.insertReportEvidenceRefs(findingsReportId, findingRefs);

      ctx.log.info("report rendered", {
        host,
        pages: pages.length,
        findings: findings.length,
        score: score?.value ?? null,
        pagesReportId,
        findingsReportId,
        evidenceRefs: { pages: pagesLinked, findings: findingsLinked },
        summaryPath,
      });

      return { completeness: 1 };
    },
  };
}
