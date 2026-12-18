import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  mskDate,
  type CrawlPageRow,
  type FindingRow,
  type NeuroMetricDailyRow,
  type ScoreRow,
} from "@seo/db";
import {
  buildDocx,
  buildProjectSummaryDocument,
  buildWeeklyDigestAdvisor,
  buildWeeklyDigestDocument,
  buildXlsx,
  renderMermaidPng,
  WEEKLY_DIGEST_LOOP_MERMAID,
  type ProjectSummaryNeuroEngine,
  type ProjectSummaryScore,
  type WeeklyDigestAuditDelta,
  type WeeklyDigestNeuroEngine,
  type WeeklyDigestPositionMover,
  type XlsxCellValue,
  type XlsxSheet,
} from "@seo/reports";
import { aggregateNeuroSources } from "@seo/neuro";
import { buildQuickWins, diffAuditSnapshots, type AuditSnapshot } from "@seo/core";
import { JobError } from "@seo/shared";
import type { DomainStore } from "./store";
import { buildQuickAuditInsights, type QuickAuditInsights } from "./quick-audit-insights";
import { emitRunNotification } from "./run-notify";
import type { MonitoringPositionLine, MonitoringSnapshot } from "./monitoring-aggregate";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * report_render (§16): собирает артефакты прогона из БД.
 *
 * Формат F3 — CSV (единственный машинный формат, который schema §5.2 разрешает
 * без внешних генераторов) + человекочитаемый Markdown рядом на диске.
 * `full_diagnostics` дополнительно получает XLSX-книгу (§16/F-T2-14): сводка,
 * страницы, находки, вклад правил и TO DO в одном файле.
 */

const SUPPORTED_KINDS = new Set([
  "quick_audit",
  "full_diagnostics",
  "neuro_monitoring",
  "monitoring",
  "seo_tags",
  "project_summary",
  "weekly_digest",
]);

/** Отчёт «Нейро-видимость» (§13.6): агрегаты базы, без данных краула. */
const NEURO_REPORT_DAYS_DEFAULT = 90;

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

function quickAuditInsightsSection(manifest: Record<string, unknown>): string {
  const raw = manifest.quickAuditInsights;
  if (!raw || typeof raw !== "object") return "_Content/link-анализ не выполнялся._";
  const insights = raw as QuickAuditInsights;
  const duplicates = insights.nearDuplicates.slice(0, 10).map((entry) =>
    `- ${entry.urls.join(" ↔ ")} — title similarity ${(entry.titleSimilarity * 100).toFixed(1)}%`);
  const orphans = insights.orphans.slice(0, 10).map((url) => `- ${url}`);
  return [
    `- страниц в графе: ${insights.linkingSummary.pages}`,
    `- внутренних ссылок: ${insights.linkingSummary.internalLinks}`,
    `- orphans: ${insights.linkingSummary.orphanCount}`,
    `- только в sitemap: ${insights.sitemapGaps.onlyInSitemap.length} примеров`,
    `- только в крауле: ${insights.sitemapGaps.onlyInCrawl.length} примеров`,
    "",
    "### Near-duplicates",
    ...duplicates,
    "",
    "### Orphans",
    ...orphans,
    ...insights.notes.map((note) => `\n_${note}_`),
  ].join("\n");
}

interface ManifestCompetitorCandidate {
  domain: string;
  queriesSeen?: number;
  top3Count?: number;
  top10Count?: number;
  sov?: number;
  closeness?: number;
  coVisibility?: number;
  directCompetitor?: boolean;
}

interface ManifestCompetitors {
  checkedAt?: string;
  ourDomain?: string;
  queries?: number;
  queriesChecked?: number;
  unavailable?: number;
  totalVisibility?: number;
  candidates?: ManifestCompetitorCandidate[];
  tracked?: Array<{ domain?: string; name?: string | null; siteType?: string | null }>;
  notes?: string[];
}

function manifestCompetitors(manifest: Record<string, unknown>): ManifestCompetitors | null {
  const competitors = manifest.competitors;
  if (!competitors || typeof competitors !== "object") return null;
  return competitors as ManifestCompetitors;
}

/**
 * F4/2.4–2.6 «Записка по конкурентам» (audit-konkurentov): раздел отчёта по
 * данным проекта (конкуренты/SoV из `manifest.competitors`), а не по внешней
 * таблице донора. Ничего не додумывает: недоступный конкурентный аудит —
 * честный «не выполнялся» (§28.8).
 */
function competitorsSection(manifest: Record<string, unknown>): string {
  const competitors = manifestCompetitors(manifest);
  if (!competitors || !Array.isArray(competitors.candidates)) {
    return "_Конкурентный аудит не выполнялся (нет данных discovery)._";
  }

  const candidates = competitors.candidates;
  if (candidates.length === 0 && !Array.isArray(competitors.tracked)) {
    return "_Конкурентный аудит выполнен, подтверждённых конкурентов нет._";
  }

  const percent = (value: number | undefined): string => {
    if (value === undefined || !Number.isFinite(value)) return "—";
    return `${Math.round(value * 100)}%`;
  };

  const lines: string[] = [];
  if (competitors.ourDomain) lines.push(`Наш домен: **${competitors.ourDomain}**.`);
  const checked = competitors.queriesChecked ?? competitors.queries ?? 0;
  if (checked > 0) {
    const unavailable = competitors.unavailable ?? 0;
    lines.push(`Выдач получено: ${checked} из ${competitors.queries ?? checked}${
      unavailable > 0 ? ` (недоступно: ${unavailable})` : ""
    }.`);
  }
  lines.push("");

  if (Array.isArray(competitors.tracked) && competitors.tracked.length > 0) {
    lines.push(
      "**Подтверждённые конкуренты:**",
      "",
      "| Домен | Название | Тип |",
      "| --- | --- | --- |",
      ...competitors.tracked.map((entry) => {
        const host = typeof entry.domain === "string" ? entry.domain : "—";
        const name = typeof entry.name === "string" && entry.name ? entry.name : "—";
        const type = typeof entry.siteType === "string" && entry.siteType ? entry.siteType : "—";
        return `| ${host.replace(/\|/g, "\\|")} | ${name.replace(/\|/g, "\\|")} | ${type.replace(/\|/g, "\\|")} |`;
      }),
      "",
    );
  }

  if (candidates.length > 0) {
    lines.push(
      "**Кандидаты по данным SERP:**",
      "",
      "| Домен | Фраз | Топ-3 | Топ-10 | SoV | Близость | Со-видимость | Прямой |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...candidates.map((candidate) => {
        const domain = (candidate.domain ?? "—").replace(/\|/g, "\\|");
        return [
          domain,
          candidate.queriesSeen ?? "—",
          candidate.top3Count ?? "—",
          candidate.top10Count ?? "—",
          percent(candidate.sov),
          percent(candidate.closeness),
          percent(candidate.coVisibility),
          candidate.directCompetitor ? "да" : "",
        ].join(" | ");
      }),
      "",
    );
  }

  if (Array.isArray(competitors.notes) && competitors.notes.length > 0) {
    lines.push("**Оговорки:**", ...competitors.notes.map((note) => `- ${note}`), "");
  }

  return lines.join("\n").trimEnd();
}

interface ManifestTodoTask {
  ruleId: string;
  severity: string;
  scope: string;
  scopeRef: string;
  titleRu: string;
  priority: number;
  affected: string[];
}

/** TO DO из `manifest.todo`: отчёт не зависит от чтения `todo_tasks`. */
function manifestTodoTasks(manifest: Record<string, unknown>): ManifestTodoTask[] {
  const todo = manifest.todo;
  if (!todo || typeof todo !== "object") return [];
  const tasks = (todo as Record<string, unknown>).tasks;
  if (!Array.isArray(tasks)) return [];
  const result: ManifestTodoTask[] = [];
  for (const item of tasks) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.ruleId !== "string") continue;
    result.push({
      ruleId: record.ruleId,
      severity: typeof record.severity === "string" ? record.severity : "info",
      scope: typeof record.scope === "string" ? record.scope : "site",
      scopeRef: typeof record.scopeRef === "string" ? record.scopeRef : "",
      titleRu: typeof record.titleRu === "string" ? record.titleRu : "",
      priority: typeof record.priority === "number" ? record.priority : 0,
      affected: Array.isArray(record.affected)
        ? record.affected.filter((value): value is string => typeof value === "string")
        : [],
    });
  }
  return result;
}

interface ManifestLlm {
  status: string;
  model: string | null;
  summary: string | null;
  priorities: string[];
  risks: string[];
  reason: string | null;
}

function manifestLlm(manifest: Record<string, unknown>): ManifestLlm | null {
  const llm = manifest.llm;
  if (!llm || typeof llm !== "object") return null;
  const record = llm as Record<string, unknown>;
  const narrative =
    record.narrative && typeof record.narrative === "object"
      ? (record.narrative as Record<string, unknown>)
      : null;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    status: typeof record.status === "string" ? record.status : "unknown",
    model: typeof record.model === "string" ? record.model : null,
    summary: narrative && typeof narrative.summary === "string" ? narrative.summary : null,
    priorities: strings(narrative?.priorities),
    risks: strings(narrative?.risks),
    reason: typeof record.reason === "string" ? record.reason : null,
  };
}

function llmSection(manifest: Record<string, unknown>): string {
  const llm = manifestLlm(manifest);
  if (!llm) return "_LLM-шаг не выполнялся._";
  if (llm.status !== "done" || !llm.summary) {
    return `_LLM-нарратив недоступен (fact-only): ${llm.reason ?? "причина не указана"}._`;
  }
  const lines = [llm.summary, ""];
  if (llm.priorities.length > 0) {
    lines.push("**Приоритеты:**", ...llm.priorities.map((item) => `- ${item}`), "");
  }
  if (llm.risks.length > 0) {
    lines.push("**Риски:**", ...llm.risks.map((item) => `- ${item}`), "");
  }
  return lines.join("\n").trimEnd();
}

function todoSection(manifest: Record<string, unknown>): string {
  const tasks = manifestTodoTasks(manifest);
  if (tasks.length === 0) return "_Задач нет._";
  return tasks
    .map(
      (task) =>
        `- [${task.priority}] ${task.titleRu} (${task.ruleId}, URL: ${task.affected.length})`,
    )
    .join("\n");
}

function toXlsxCell(value: unknown): XlsxCellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "да" : "нет";
  return String(value);
}

function buildDiagnosticsSheets(input: {
  host: string;
  generatedAt: string;
  pages: readonly CrawlPageRow[];
  findings: readonly FindingRow[];
  breakdown: readonly ScoreBreakdownEntry[];
  score: ScoreRow | null;
  manifest: Record<string, unknown>;
}): XlsxSheet[] {
  const todo = manifestTodoTasks(input.manifest);
  const llm = manifestLlm(input.manifest);

  const summary: XlsxCellValue[][] = [
    ["Показатель", "Значение"],
    ["Хост", input.host],
    ["Сгенерировано", input.generatedAt],
    ["SEO-скор", input.score?.value ?? null],
    ["Конфиг скора", input.score?.scoringVersion ?? null],
    ["Страниц", input.pages.length],
    ["Находок", input.findings.length],
    ["Правил в скоре", input.breakdown.length],
    ["TO DO задач", todo.length],
    [
      "LLM",
      llm === null
        ? "не выполнялся"
        : llm.status === "done"
          ? `ok (${llm.model ?? "модель не указана"})`
          : `недоступен: ${llm.reason ?? "причина не указана"}`,
    ],
  ];
  if (llm?.summary) summary.push(["LLM-резюме", llm.summary]);
  if (llm && llm.priorities.length > 0) {
    summary.push(["LLM-приоритеты", llm.priorities.join("; ")]);
  }
  if (llm && llm.risks.length > 0) summary.push(["LLM-риски", llm.risks.join("; ")]);

  const pageRows: XlsxCellValue[][] = [
    ["url", "final_url", "status", "depth", "title", "description_chars", "word_count", "h1_count", "ttfb_ms", "content_type"],
    ...input.pages.map((page) => [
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

  const findingRows: XlsxCellValue[][] = [
    ["rule_id", "severity", "url", "message", "data"],
    ...input.findings.map((finding) => [
      finding.ruleId,
      finding.severity,
      finding.url ?? "",
      findingMessage(finding),
      findingData(finding),
    ]),
  ];

  const scoreRows: XlsxCellValue[][] = [
    ["rule_id", "severity", "affected", "coverage", "penalty"],
    ...input.breakdown.map((entry) => [
      entry.ruleId,
      entry.severity,
      entry.affected,
      entry.coverage,
      entry.penalty,
    ]),
  ];

  const todoRows: XlsxCellValue[][] = [
    ["priority", "rule_id", "severity", "scope", "scope_ref", "title", "affected"],
    ...todo.map((task) => [
      task.priority,
      task.ruleId,
      task.severity,
      task.scope,
      task.scopeRef,
      task.titleRu,
      task.affected.join("\n"),
    ]),
  ];

  return [
    { name: "Сводка", rows: summary },
    { name: "Страницы", rows: pageRows },
    { name: "Находки", rows: findingRows },
    { name: "Скоры", rows: scoreRows },
    { name: "TO DO", rows: todoRows },
  ].map((sheet) => ({
    name: sheet.name,
    rows: sheet.rows.map((row) => row.map(toXlsxCell)),
  }));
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
    "## LLM-резюме",
    "",
    llmSection(manifest),
    "",
    "## TO DO",
    "",
    todoSection(manifest),
    "",
    "## Sitemap",
    "",
    sitemapSection(manifest),
    "",
    "## Content/link-анализ",
    "",
    quickAuditInsightsSection(manifest),
    "",
    "## Конкуренты",
    "",
    competitorsSection(manifest),
    "",
  ].join("\n");
}

function buildNeuroSummary(input: {
  projectId: string;
  periodDays: number;
  generatedAt: string;
  metrics: readonly NeuroMetricDailyRow[];
  manifest: Record<string, unknown>;
}): string {
  const latestByEngine = new Map<string, NeuroMetricDailyRow>();
  for (const row of input.metrics) {
    const current = latestByEngine.get(row.engine);
    if (current === undefined || row.date > current.date) latestByEngine.set(row.engine, row);
  }

  const format = (value: number | null): string => (value === null ? "н/д" : String(value));
  const rate = (value: number | null): string =>
    value === null ? "н/д" : `${(value * 100).toFixed(1)}%`;

  const rows = [...latestByEngine.values()]
    .sort((left, right) => left.engine.localeCompare(right.engine))
    .map(
      (row) =>
        `| ${row.engine} | ${row.date} | ${row.promptsChecked} | ${rate(row.mentionRate)} | ${rate(row.citationRate)} | ${format(row.avgSourcePosition)} | ${rate(row.sov)} | ${format(row.geoRank)} |`,
    )
    .join("\n");

  const neuro = input.manifest.neuroMetrics;
  const manifestNotes: string[] = [];
  const dynamics: string[] = [];
  if (neuro && typeof neuro === "object") {
    const record = neuro as Record<string, unknown>;
    if (Array.isArray(record.notes)) {
      for (const note of record.notes) {
        if (typeof note === "string") manifestNotes.push(note);
      }
    }
    if (Array.isArray(record.sets)) {
      for (const rawSet of record.sets) {
        if (!rawSet || typeof rawSet !== "object") continue;
        const set = rawSet as Record<string, unknown>;
        const setName = typeof set.setName === "string" ? set.setName : "набор";
        if (!Array.isArray(set.dynamics)) continue;
        for (const rawDelta of set.dynamics) {
          if (!rawDelta || typeof rawDelta !== "object") continue;
          const delta = rawDelta as Record<string, unknown>;
          const engine = typeof delta.engine === "string" ? delta.engine : "?";
          const number = (value: unknown): string =>
            typeof value === "number" ? `${value > 0 ? "+" : ""}${value}` : "н/д";
          dynamics.push(
            `| ${setName} | ${engine} | ${number(delta.mentionRateDelta)} | ${number(delta.citationRateDelta)} | ${number(delta.geoRankDelta)} |`,
          );
        }
      }
    }
  }

  const notes = manifestNotes.length > 0 ? manifestNotes : [
    "метрики по нашей базе проверок — это периодическая выборка, а не realtime всего рынка (§13.7)",
  ];

  return [
    "# Нейро-видимость",
    "",
    `Проект: ${input.projectId}`,
    `Сгенерировано: ${input.generatedAt}`,
    `Период: ${input.periodDays} дней`,
    "",
    "## Последние метрики по движкам",
    "",
    input.metrics.length === 0
      ? "_Агрегатов за период нет — данных для метрик нет («н/д»), это не нули._"
      : "| Движок | Дата | ok | Упоминания | Цитирования | Ср. позиция | SoV | GEO Rank |\n| --- | --- | --- | --- | --- | --- | --- | --- |",
    rows,
    "",
    "## Динамика",
    "",
    dynamics.length === 0
      ? "_Сравнивать не с чем: предыдущих агрегатов с тем же набором отслеживаемых нет._"
      : "| Набор | Движок | Δ упоминаний | Δ цитирований | Δ GEO Rank |\n| --- | --- | --- | --- | --- |",
    dynamics.join("\n"),
    "",
    "## Пометки",
    "",
    ...notes.map((note) => `- ${note}`),
    "",
    "_GEO Rank проектно-локален: знаменатель — максимум цитирований в базе этого проекта за 180 дней (§13.9)._",
    "",
  ].join("\n");
}

function neuroMetricsCsv(metrics: readonly NeuroMetricDailyRow[]): unknown[][] {
  return [
    [
      "date",
      "engine",
      "set_id",
      "prompts_checked",
      "mention_rate",
      "citation_rate",
      "avg_source_position",
      "sov",
      "sov_tracked",
      "geo_rank",
      "base_size",
      "tracked_set_hash",
    ],
    ...metrics.map((row) => [
      row.date,
      row.engine,
      row.setId,
      row.promptsChecked,
      row.mentionRate ?? "",
      row.citationRate ?? "",
      row.avgSourcePosition ?? "",
      row.sov ?? "",
      row.sovTracked ?? "",
      row.geoRank ?? "",
      row.baseSize,
      row.trackedSetHash ?? "",
    ]),
  ];
}

async function renderNeuroReport(
  ctx: JobContext,
  store: DomainStore,
  reportKind: string,
  now: () => Date,
): Promise<HandlerResult> {
  const projectIdRaw = ctx.job.payload.projectId;
  const projectId =
    typeof projectIdRaw === "string" && projectIdRaw.trim().length > 0 ? projectIdRaw.trim() : null;
  if (projectId === null) {
    throw new JobError("validation", "report_render: neuro_monitoring требует payload.projectId");
  }

  const periodDaysRaw = ctx.job.payload.periodDays;
  const periodDays =
    typeof periodDaysRaw === "number" && Number.isFinite(periodDaysRaw)
      ? Math.max(1, Math.min(365, Math.trunc(periodDaysRaw)))
      : NEURO_REPORT_DAYS_DEFAULT;

  const generated = now();
  const since = mskDate(new Date(generated.getTime() - periodDays * 86_400_000));
  const metrics = await store.listNeuroMetricsDaily({ projectId, since, limit: 5_000 });
  const run = await ctx.queue.getRun(ctx.job.runId);
  const manifest = run?.manifest ?? {};
  const generatedAt = generated.toISOString();

  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });

  const metricsPath = resolve(outputDir, `${reportKind}-metrics.csv`);
  const summaryPath = resolve(outputDir, `${reportKind}-summary.md`);
  writeFileSync(metricsPath, buildCsv(neuroMetricsCsv(metrics)), "utf8");
  writeFileSync(
    summaryPath,
    buildNeuroSummary({ projectId, periodDays, generatedAt, metrics, manifest }),
    "utf8",
  );

  const metricsReportId = await store.replaceReport(ctx.job.runId, {
    template: `${reportKind}_metrics`,
    format: "csv",
    path: metricsPath,
    evidenceComplete: false,
  });
  await store.updateRunManifest(ctx.job.runId, { reportPeriod: { from: since, to: mskDate(generated) } });

  ctx.log.info("neuro report rendered", {
    projectId,
    periodDays,
    rows: metrics.length,
    metricsReportId,
    summaryPath,
  });

  return { completeness: 1 };
}

/**
 * Спека project-docx-report: DOCX-сводка проекта для пересылки маркетологом.
 * Read-only: те же агрегаты, что в UI (scores/findings/neuro metrics/sources).
 */
async function renderProjectSummaryReport(
  ctx: JobContext,
  store: DomainStore,
  now: () => Date,
): Promise<HandlerResult> {
  const projectIdRaw = ctx.job.payload.projectId;
  const projectId =
    typeof projectIdRaw === "string" && projectIdRaw.trim().length > 0 ? projectIdRaw.trim() : null;
  if (projectId === null) {
    throw new JobError("validation", "report_render: project_summary требует payload.projectId");
  }

  const generated = now();
  const domain = (await store.getProjectDomain(projectId)) ?? projectId;
  const periodDays = NEURO_REPORT_DAYS_DEFAULT;

  // Скоры и находки — из последнего краул-прогона проекта.
  const crawlRunId = await store.latestCrawlRunId(projectId);
  const scoreKinds = [
    ["seo", "SEO"],
    ["geo", "GEO"],
    ["aeo", "AEO"],
  ] as const;
  const scores: ProjectSummaryScore[] = [];
  let findings: Awaited<ReturnType<DomainStore["listFindings"]>> = [];
  if (crawlRunId !== null) {
    findings = await store.listFindings(crawlRunId);
    for (const [kind, label] of scoreKinds) {
      const score = await store.getScore(crawlRunId, kind);
      scores.push({ kind, label, value: score?.value ?? null });
    }
  }

  const severityRank: Record<string, number> = { critical: 0, warning: 1, info: 2 };
  const topFindings = [...findings]
    .sort(
      (a, b) =>
        (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) ||
        a.ruleId.localeCompare(b.ruleId),
    )
    .slice(0, 20)
    .map((finding) => {
      const data = finding.data ?? {};
      const titleRaw = data.title ?? data.message ?? data.summary;
      return {
        severity: finding.severity,
        ruleId: finding.ruleId,
        title: typeof titleRaw === "string" && titleRaw.length > 0 ? titleRaw : finding.ruleId,
        url: finding.url,
      };
    });

  // Нейро-метрики за период: последняя строка на движок.
  const since = mskDate(new Date(generated.getTime() - periodDays * 86_400_000));
  const metrics = await store.listNeuroMetricsDaily({ projectId, since, limit: 5_000 });
  const latestByEngine = new Map<string, (typeof metrics)[number]>();
  for (const row of metrics) latestByEngine.set(row.engine, row);

  const sentimentAvg = (breakdown: Record<string, unknown>): number | null => {
    const sentiment = breakdown.sentiment;
    if (typeof sentiment !== "object" || sentiment === null) return null;
    const avg = (sentiment as Record<string, unknown>).avgScore;
    return typeof avg === "number" ? avg : null;
  };
  const neuroEngines: ProjectSummaryNeuroEngine[] = [...latestByEngine.values()]
    .sort((a, b) => a.engine.localeCompare(b.engine))
    .map((row) => ({
      engine: row.engine,
      checks: row.promptsChecked,
      mentionRate: row.mentionRate,
      citationRate: row.citationRate,
      geoRank: row.geoRank,
      sentimentAvg: sentimentAvg(row.breakdown ?? {}),
    }));

  // Источники цитирований — тот же агрегатор, что и экран проекта.
  const checks = await store.listAiChecks({ projectId, statuses: ["ok"], limit: 1_000 });
  const sources = aggregateNeuroSources(checks, domain);

  const snapshots = await store.listAuditSnapshots(projectId, 20);
  const openTodos = await store.listTodoTasks(projectId, ["open", "in_progress"]);

  const document = buildProjectSummaryDocument({
    projectName: domain,
    domain,
    generatedAt: generated.toISOString(),
    periodLabel: `за ${periodDays} дней`,
    scores,
    findings: topFindings,
    neuroEngines,
    topSourceDomains: sources.domains.slice(0, 10).map((d) => ({
      domain: d.domain,
      citations: d.citations,
    })),
    openTodoCount: openTodos.length,
    runs: snapshots.map((snapshot) => ({
      toolId: snapshot.kind,
      status: snapshot.label,
      createdAt: String(snapshot.date).slice(0, 10),
    })),
  });

  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });
  const fileName = `project-summary-${mskDate(generated).replaceAll("-", "")}.docx`;
  const docxPath = resolve(outputDir, fileName);
  writeFileSync(docxPath, buildDocx(document));

  const reportId = await store.replaceReport(ctx.job.runId, {
    template: "project_summary",
    format: "docx",
    path: docxPath,
    evidenceComplete: false,
  });

  ctx.log.info("project summary report rendered", {
    projectId,
    findings: topFindings.length,
    engines: neuroEngines.length,
    reportId,
  });

  return { completeness: 1 };
}

/**
 * Спека weekly-digest: еженедельный DOCX-дайджест дельт проекта.
 * Read-only: diff последних двух audit-снапшотов, нейро-метрики за 7 vs 14 дней,
 * movers позиций, открытые TO DO. Без LLM.
 */
/** Ключ ISO-недели (YYYY-Www) для дедупликации дайджеста. */
function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

async function renderWeeklyDigestReport(
  ctx: JobContext,
  store: DomainStore,
  now: () => Date,
): Promise<HandlerResult> {
  const projectIdRaw = ctx.job.payload.projectId;
  const projectId =
    typeof projectIdRaw === "string" && projectIdRaw.trim().length > 0 ? projectIdRaw.trim() : null;
  if (projectId === null) {
    throw new JobError("validation", "report_render: weekly_digest требует payload.projectId");
  }

  const generated = now();
  const domain = (await store.getProjectDomain(projectId)) ?? projectId;
  const DAY = 86_400_000;
  const today = mskDate(generated);
  const weekAgo = mskDate(new Date(generated.getTime() - 7 * DAY));

  // 1. Аудит: diff двух последних снапшотов (baseline — если снапшот один).
  const snapshots = await store.listAuditSnapshots(projectId, 2);
  let audit: WeeklyDigestAuditDelta | null = null;
  if (snapshots.length > 0) {
    const current = snapshots[0]!.data as unknown as AuditSnapshot;
    const previous =
      snapshots.length > 1 ? (snapshots[1]!.data as unknown as AuditSnapshot) : null;
    const diff = diffAuditSnapshots(previous, current);
    if (diff.kind === "comparison") {
      const f = diff.findings;
      audit = {
        newFindings: f.new.length,
        resolvedFindings: f.resolved.length,
        worsenedFindings: f.worsened.length,
        improvedFindings: f.improved.length,
        criticalNew: f.new
          .filter((finding) => finding.severity === "critical")
          .map((finding) => finding.message ?? finding.ruleId),
      };
    } else {
      audit = null; // baseline — первый дайджест
    }
  }

  // 2. Позиции: movers за последние 7 дней против окна 7–14 дней назад.
  // Окно 56 дней — для «быстрых побед» (зона 11–30); выборки movers идут
  // по порогам дат и от расширения окна не меняются (спека weekly-digest-advisor).
  const positions = await store.listPositionSnapshots({
    projectId,
    windowDays: 56,
    now: generated,
  });
  const moversByPhrase = new Map<
    string,
    { before: number | null; beforeDate: string; after: number | null; afterDate: string }
  >();
  for (const row of positions) {
    if (row.organicPosition === null) continue;
    const entry = moversByPhrase.get(row.phrase) ?? {
      before: null,
      beforeDate: "",
      after: null,
      afterDate: "",
    };
    if (row.date >= weekAgo) {
      if (row.date >= entry.afterDate) {
        entry.after = row.organicPosition;
        entry.afterDate = row.date;
      }
    } else if (row.date >= entry.beforeDate) {
      entry.before = row.organicPosition;
      entry.beforeDate = row.date;
    }
    moversByPhrase.set(row.phrase, entry);
  }
  const movers: WeeklyDigestPositionMover[] = [...moversByPhrase.entries()]
    .filter(([, m]) => m.before !== null && m.after !== null && m.before !== m.after)
    .map(([phrase, m]) => ({ phrase, before: m.before, after: m.after }));
  movers.sort((a, b) => (a.before! - a.after!) - (b.before! - b.after!));
  const positionGainers = movers.filter((m) => m.before! - m.after! > 0).slice(0, 5);
  const positionLosers = movers.filter((m) => m.before! - m.after! < 0).slice(-5).reverse();

  // 3. Нейро: метрики за последние 7 дней против предыдущих 7.
  const since = mskDate(new Date(generated.getTime() - 14 * DAY));
  const metrics = await store.listNeuroMetricsDaily({ projectId, since, limit: 5_000 });
  const neuroByEngine = new Map<string, WeeklyDigestNeuroEngine>();
  const windowOf = (date: string): "current" | "previous" | null =>
    date >= weekAgo ? "current" : date >= since ? "previous" : null;
  const latestInWindow = new Map<string, { current?: (typeof metrics)[number]; previous?: (typeof metrics)[number] }>();
  for (const row of metrics) {
    const win = windowOf(row.date);
    if (win === null) continue;
    const entry = latestInWindow.get(row.engine) ?? {};
    const existing = entry[win];
    if (!existing || row.date > existing.date) entry[win] = row;
    latestInWindow.set(row.engine, entry);
  }
  for (const [engine, pair] of latestInWindow) {
    const cur = pair.current;
    const prev = pair.previous;
    const sentiment = cur?.breakdown?.sentiment as { avgScore?: unknown } | undefined;
    neuroByEngine.set(engine, {
      engine,
      mentionRateDelta:
        cur?.mentionRate != null && prev?.mentionRate != null
          ? cur.mentionRate - prev.mentionRate
          : null,
      citationRateDelta:
        cur?.citationRate != null && prev?.citationRate != null
          ? cur.citationRate - prev.citationRate
          : null,
      sentimentAvg: typeof sentiment?.avgScore === "number" ? sentiment.avgScore : null,
      checks: cur?.promptsChecked ?? 0,
    });
  }

  // 4. Действия: открытые TO DO по приоритету.
  const todos = await store.listTodoTasks(projectId, ["open", "in_progress"]);
  const actions = [...todos]
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 5)
    .map((todo) => todo.titleRu);

  // 5. Советник: приоритеты недели из уже собранных фактов (без LLM).
  const quickWins = buildQuickWins(positions, { now: generated });
  const firstWin = quickWins.wins[0];
  const advisor = buildWeeklyDigestAdvisor({
    quickWinsTotal: quickWins.total,
    quickWinExample: firstWin ? { phrase: firstWin.phrase, position: firstWin.position } : null,
    criticalNewCount: audit?.criticalNew.length ?? 0,
    topLoser:
      positionLosers[0] !== undefined
        ? {
            phrase: positionLosers[0].phrase,
            before: positionLosers[0].before,
            after: positionLosers[0].after,
          }
        : null,
    citationDropEngines: [...neuroByEngine.values()]
      .filter((engine) => engine.citationRateDelta !== null && engine.citationRateDelta < 0)
      .map((engine) => engine.engine),
  });

  // Схема цикла в шапке дайджеста; при сбое рендера отчёт выходит без неё.
  const loopDiagram = await renderMermaidPng(WEEKLY_DIGEST_LOOP_MERMAID);

  const document = buildWeeklyDigestDocument({
    projectName: domain,
    domain,
    generatedAt: generated.toISOString(),
    periodLabel: `${weekAgo} – ${today}`,
    audit,
    positionGainers,
    positionLosers,
    neuroEngines: [...neuroByEngine.values()].sort((a, b) => a.engine.localeCompare(b.engine)),
    actions,
    advisor,
    openTodoCount: todos.length,
    loopDiagram: loopDiagram ?? undefined,
  });

  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });
  const fileName = `weekly-digest-${today.replaceAll("-", "")}.docx`;
  const docxPath = resolve(outputDir, fileName);
  writeFileSync(docxPath, buildDocx(document));

  await store.updateRunManifest(ctx.job.runId, { reportPeriod: { from: weekAgo, to: today } });
  const reportId = await store.replaceReport(ctx.job.runId, {
    template: "weekly_digest",
    format: "docx",
    path: docxPath,
    evidenceComplete: false,
  });

  // Спека weekly-digest: уведомление «Дайджест готов» инициатору прогона.
  // Идемпотентность — deliveryDedupeKey по (project, ISO-неделя).
  const digestRun = await ctx.queue.getRun(ctx.job.runId);
  if (digestRun?.initiatedBy) {
    const isoWeek = isoWeekKey(new Date(`${today}T00:00:00Z`));
    await store.emitNotification({
      userId: digestRun.initiatedBy,
      projectId,
      kind: "weekly_digest",
      severity: "info",
      titleRu: `Еженедельный дайджест готов: ${domain}`,
      bodyRu: `Период ${weekAgo} – ${today}: новых находок ${audit?.newFindings ?? "—"}, решено ${audit?.resolvedFindings ?? "—"}.`,
      entityType: "report",
      entityId: reportId,
      deliveryDedupeKey: `weekly_digest:${projectId}:${isoWeek}`,
    });
  }

  ctx.log.info("weekly digest rendered", {
    projectId,
    auditKind: audit === null ? "baseline" : "comparison",
    movers: movers.length,
    engines: neuroByEngine.size,
    reportId,
  });

  return { completeness: 1 };
}

interface SeoTagManifestRow {
  url: string;
  finalUrl?: string | null;
  status?: number | null;
  title?: string | null;
  titlePx?: number | null;
  description?: string | null;
  descriptionPx?: number | null;
  h1?: string[];
  h1Count?: number;
  issues?: string[];
  error?: string | null;
}

interface SeoTagDuplicate {
  value: string;
  count: number;
  urls: string[];
}

interface SeoTagManifest {
  checkedAt?: string;
  urlCount?: number;
  checked?: number;
  failed?: number;
  rows?: SeoTagManifestRow[];
  findingsCount?: number;
  duplicates?: { titles?: SeoTagDuplicate[]; descriptions?: SeoTagDuplicate[] };
  generation?: {
    enabled?: boolean;
    template?: string | null;
    note?: string | null;
    rows?: unknown[];
  };
  notes?: string[];
}

function manifestSeoTags(manifest: Record<string, unknown>): SeoTagManifest | null {
  const raw = manifest.seoTags;
  if (!raw || typeof raw !== "object") return null;
  return raw as SeoTagManifest;
}

function seoTagsCsv(rows: readonly SeoTagManifestRow[]): XlsxCellValue[][] {
  return [
    [
      "url",
      "final_url",
      "status",
      "title",
      "title_px",
      "description",
      "description_px",
      "h1",
      "h1_count",
      "issues",
      "error",
    ],
    ...rows.map((row) => [
      row.url,
      row.finalUrl ?? "",
      row.status ?? "",
      row.title ?? "",
      row.titlePx ?? "",
      row.description ?? "",
      row.descriptionPx ?? "",
      (row.h1 ?? []).join(" | "),
      row.h1Count ?? (row.h1 ?? []).length,
      (row.issues ?? []).join("; "),
      row.error ?? "",
    ]),
  ];
}

function seoTagsDuplicates(seo: SeoTagManifest): XlsxCellValue[][] {
  const titles = seo.duplicates?.titles ?? [];
  const descriptions = seo.duplicates?.descriptions ?? [];
  return [
    ["Поле", "Значение", "Количество", "URL"],
    ...titles.map((group) => ["title", group.value, group.count, group.urls.join(", ")]),
    ...descriptions.map((group) => ["description", group.value, group.count, group.urls.join(", ")]),
  ];
}

function buildSeoTagsSummary(input: {
  generatedAt: string;
  seo: SeoTagManifest;
  rows: readonly SeoTagManifestRow[];
  findings: readonly FindingRow[];
}): string {
  const { seo, rows, findings } = input;
  const issueRows = rows.filter((row) => (row.issues ?? []).length > 0);
  const duplicateTitles = seo.duplicates?.titles ?? [];
  const duplicateDescriptions = seo.duplicates?.descriptions ?? [];

  const notes: string[] = [];
  for (const note of seo.notes ?? []) notes.push(note);
  if (rows.length === 0) {
    notes.push(
      "URL для проверки не найдено — таблица пуста, это не «всё хорошо», а отсутствие данных",
    );
  }
  if (seo.generation?.enabled) {
    notes.push(
      `генерация TDH включена: шаблон ${seo.generation.template ?? "не задан"}, строк ${seo.generation.rows?.length ?? 0}`,
    );
  } else if (seo.generation?.note) {
    notes.push(seo.generation.note);
  }
  if (seo.generation?.enabled === false && (seo.generation.rows?.length ?? 0) === 0) {
    notes.push(
      "TDH не генерировались: генерация выключена или шаблон не дал результата (LLM-генерация — F4)",
    );
  }
  if (notes.length === 0) {
    notes.push("пометок нет: SERP-шаг и проверка тегов отработали без деградации");
  }

  return [
    "# SEO-теги по запросу",
    "",
    `Сгенерировано: ${input.generatedAt}`,
    `Проверено по манифесту: ${seo.checkedAt ?? "н/д"}`,
    "",
    "## Сводка",
    "",
    `- URL в выдаче: ${seo.urlCount ?? rows.length}`,
    `- Проверено: ${seo.checked ?? rows.length - (seo.failed ?? 0)}`,
    `- С ошибками: ${seo.failed ?? rows.filter((row) => row.error).length}`,
    `- Находок: ${seo.findingsCount ?? findings.length}`,
    `- Дубликатов Title: ${duplicateTitles.length}`,
    `- Дубликатов Description: ${duplicateDescriptions.length}`,
    "",
    "## Дубликаты",
    "",
    duplicateTitles.length + duplicateDescriptions.length === 0
      ? "_Дубликатов Title/Description не найдено._"
      : [
          "| Поле | Значение | Количество | URL |",
          "| --- | --- | --- | --- |",
          ...duplicateTitles.map(
            (group) => `| title | ${group.value} | ${group.count} | ${group.urls.join(", ")} |`,
          ),
          ...duplicateDescriptions.map(
            (group) =>
              `| description | ${group.value} | ${group.count} | ${group.urls.join(", ")} |`,
          ),
        ].join("\n"),
    "",
    "## Проблемные страницы",
    "",
    issueRows.length === 0
      ? "_Страниц с замечаниями по §17.22 нет._"
      : [
          "| URL | Title, px | Description, px | Замечания |",
          "| --- | --- | --- | --- |",
          ...issueRows.slice(0, 200).map(
            (row) =>
              `| ${row.url} | ${row.titlePx ?? "н/д"} | ${row.descriptionPx ?? "н/д"} | ${(row.issues ?? []).join("; ")} |`,
          ),
        ].join("\n"),
    "",
    "## Пометки",
    "",
    ...notes.map((note) => `- ${note}`),
    "",
  ].join("\n");
}


function payloadProjectId(payload: Record<string, unknown>): string | null {
  const raw = payload.projectId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function monitoringPositionRows(lines: readonly MonitoringPositionLine[]): XlsxCellValue[][] {
  return [
    [
      "Фраза",
      "Движок",
      "Регион",
      "Устройство",
      "Дата",
      "Позиция",
      "Прошлая дата",
      "Прошлая позиция",
      "Δ",
      "Статус",
      "URL",
    ],
    ...lines.map((line) => [
      line.phrase,
      line.engine,
      line.region,
      line.device,
      line.date,
      line.position ?? "",
      line.previousDate ?? "",
      line.previousPosition ?? "",
      line.position !== null && line.previousPosition !== null
        ? line.previousPosition - line.position
        : "",
      line.status,
      line.rankingUrl ?? "",
    ]),
  ];
}

function monitoringTrafficRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  return [
    ["Дата", "Источник", "Канал", "Визиты", "Пользователи"],
    ...snapshot.traffic.rows.map((row) => [
      row.date,
      row.source,
      row.channel,
      row.sessions,
      row.users,
    ]),
  ];
}

function monitoringWebmasterRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  return [
    ["Дата", "Показы", "Клики"],
    ...snapshot.webmaster.rows.map((row) => [row.date, row.impressions, row.clicks]),
  ];
}

function monitoringIndexRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  if (snapshot.index === null || snapshot.index.rows.length === 0) {
    return [["Данных индексации в прогоне нет"]];
  }
  return [
    ["URL", "Источник", "Статус", "Приблизительно", "Ошибка"],
    ...snapshot.index.rows.map((row) => [
      row.url,
      row.source,
      row.status,
      row.approximate ? "да" : "нет",
      row.error ?? "",
    ]),
  ];
}

function monitoringFilterRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  return [
    ["URL", "Вердикт", "Уверенность", "Проверено", "Признаки"],
    ...snapshot.filters.entries.map((entry) => [
      entry.url ?? "домен",
      entry.verdict,
      entry.confidence,
      entry.checkedAt,
      entry.signals.join(", "),
    ]),
  ];
}

function monitoringNeuroRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  return [
    ["Движок", "Дата", "Проверок ok", "Упоминания", "Цитирования", "GEO Rank"],
    ...snapshot.neuro.map((row) => [
      row.engine,
      row.date,
      row.promptsChecked,
      row.mentionRate ?? "н/д",
      row.citationRate ?? "н/д",
      row.geoRank ?? "н/д",
    ]),
  ];
}

function monitoringSummaryRows(snapshot: MonitoringSnapshot): XlsxCellValue[][] {
  const trafficText =
    snapshot.traffic.bySource.length === 0
      ? "н/д"
      : snapshot.traffic.bySource
          .map((bucket) => `${bucket.source}: ${bucket.sessions}`)
          .join(", ");
  return [
    ["Показатель", "Значение"],
    ["Проект", snapshot.projectId],
    ["Период", `${snapshot.from} — ${snapshot.to} (${snapshot.periodDays} дн.)`],
    ["Сгенерировано", snapshot.generatedAt],
    ["Фраз с позициями", snapshot.positions.total],
    ["Найдено в ТОП", snapshot.positions.found],
    ["Выросли", snapshot.positions.improved],
    ["Упали", snapshot.positions.worsened],
    ["Визиты по источникам", trafficText],
    ["Показы Вебмастера", snapshot.webmaster.days === 0 ? "н/д" : snapshot.webmaster.impressions],
    ["Клики Вебмастера", snapshot.webmaster.days === 0 ? "н/д" : snapshot.webmaster.clicks],
    ["Проверок фильтров", snapshot.filters.checks],
    ["Движков с нейро-метриками", snapshot.neuro.length],
  ];
}

async function renderMonitoringReport(
  ctx: JobContext,
  store: DomainStore,
  reportKind: string,
): Promise<HandlerResult> {
  const projectId = payloadProjectId(ctx.job.payload);
  if (projectId === null) {
    throw new JobError("validation", "report_render: monitoring требует payload.projectId");
  }

  const run = await ctx.queue.getRun(ctx.job.runId);
  const manifest = run?.manifest ?? {};
  const rawSnapshot = manifest.monitoring;
  if (!rawSnapshot || typeof rawSnapshot !== "object") {
    throw new JobError(
      "validation",
      "report_render: нет снапшота monitoring — шаг monitoring_aggregate не выполнялся",
    );
  }
  const snapshot = rawSnapshot as MonitoringSnapshot;

  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });

  const positionsPath = resolve(outputDir, `${reportKind}-positions.csv`);
  const summaryPath = resolve(outputDir, `${reportKind}-summary.md`);
  const workbookPath = resolve(outputDir, `${reportKind}.xlsx`);

  writeFileSync(positionsPath, buildCsv(monitoringPositionRows(snapshot.positions.lines)), "utf8");
  writeFileSync(summaryPath, buildMonitoringSummary(snapshot), "utf8");
  writeFileSync(
    workbookPath,
    buildXlsx({
      sheets: [
        { name: "Сводка", rows: monitoringSummaryRows(snapshot), headerRows: 1 },
        { name: "Позиции", rows: monitoringPositionRows(snapshot.positions.lines), headerRows: 1 },
        { name: "Трафик", rows: monitoringTrafficRows(snapshot), headerRows: 1 },
        { name: "Вебмастер", rows: monitoringWebmasterRows(snapshot), headerRows: 1 },
        { name: "Индексация", rows: monitoringIndexRows(snapshot), headerRows: 1 },
        { name: "Фильтры", rows: monitoringFilterRows(snapshot), headerRows: 1 },
        { name: "Нейро", rows: monitoringNeuroRows(snapshot), headerRows: 1 },
      ],
    }),
  );

  const positionsReportId = await store.replaceReport(ctx.job.runId, {
    template: `${reportKind}_positions`,
    format: "csv",
    path: positionsPath,
    evidenceComplete: false,
  });
  const workbookReportId = await store.replaceReport(ctx.job.runId, {
    template: reportKind,
    format: "xlsx",
    path: workbookPath,
    evidenceComplete: false,
  });

  ctx.log.info("monitoring report rendered", {
    projectId,
    periodDays: snapshot.periodDays,
    positions: snapshot.positions.total,
    trafficDays: snapshot.traffic.days,
    filters: snapshot.filters.checks,
    neuro: snapshot.neuro.length,
    positionsReportId,
    workbookReportId,
    summaryPath,
  });

  return { completeness: 1 };
}

function buildMonitoringSummary(snapshot: MonitoringSnapshot): string {
  const formatRate = (value: number | null): string =>
    value === null ? "н/д" : `${(value * 100).toFixed(1)}%`;
  const trafficText =
    snapshot.traffic.bySource.length === 0
      ? "н/д"
      : snapshot.traffic.bySource
          .map((bucket) => `${bucket.source}: ${bucket.sessions} визитов / ${bucket.users} польз.`)
          .join("; ");

  return [
    "# Мониторинг",
    "",
    `Проект: ${snapshot.projectId}`,
    `Период: ${snapshot.from} — ${snapshot.to} (${snapshot.periodDays} дн.)`,
    `Сгенерировано: ${snapshot.generatedAt}`,
    "",
    "## Сводка",
    "",
    "| Показатель | Значение |",
    "| --- | --- |",
    `| Фраз с позициями | ${snapshot.positions.total} |`,
    `| Найдено в ТОП | ${snapshot.positions.found} |`,
    `| Выросли | ${snapshot.positions.improved} |`,
    `| Упали | ${snapshot.positions.worsened} |`,
    `| Трафик | ${trafficText} |`,
    `| Показы Вебмастера | ${snapshot.webmaster.days === 0 ? "н/д" : snapshot.webmaster.impressions} |`,
    `| Клики Вебмастера | ${snapshot.webmaster.days === 0 ? "н/д" : snapshot.webmaster.clicks} |`,
    `| Проверок фильтров | ${snapshot.filters.checks} |`,
    `| Нейро-движков с метриками | ${snapshot.neuro.length} |`,
    "",
    "## Позиции",
    "",
    snapshot.positions.lines.length === 0
      ? "_Позиций за период нет — раздел пуст, это отсутствие данных, а не «все упали»._"
      : [
          "| Фраза | Движок | Позиция | Прошлая | Δ |",
          "| --- | --- | --- | --- | --- |",
          ...snapshot.positions.lines.slice(0, 200).map((line) => {
            const delta =
              line.position !== null && line.previousPosition !== null
                ? line.previousPosition - line.position
                : null;
            return `| ${line.phrase} | ${line.engine} | ${line.position ?? "не найден"} | ${line.previousPosition ?? "н/д"} | ${delta === null ? "н/д" : delta > 0 ? `+${delta}` : String(delta)} |`;
          }),
        ].join("\n"),
    "",
    "## Индексация",
    "",
    snapshot.index === null
      ? "_Данных индексации в прогоне нет._"
      : `Источник: ${snapshot.index.source ?? "н/д"}; проверено ${snapshot.index.urlCount}: в индексе ${snapshot.index.indexed}, не в индексе ${snapshot.index.notIndexed}, неизвестно ${snapshot.index.unknown}.`,
    "",
    "## Фильтры",
    "",
    snapshot.filters.verdicts.length === 0
      ? "_Проверок фильтров за период нет._"
      : snapshot.filters.verdicts
          .map((entry) => `- ${entry.verdict}: ${entry.count}`)
          .join("\n"),
    "",
    "## Нейро",
    "",
    snapshot.neuro.length === 0
      ? "_Нейро-метрик за период нет — это не нулевая видимость, а отсутствие проверок._"
      : [
          "| Движок | Дата | Упоминания | Цитирования | GEO Rank |",
          "| --- | --- | --- | --- | --- |",
          ...snapshot.neuro.map(
            (row) =>
              `| ${row.engine} | ${row.date} | ${formatRate(row.mentionRate)} | ${formatRate(row.citationRate)} | ${row.geoRank ?? "н/д"} |`,
          ),
        ].join("\n"),
    "",
    "## Пометки",
    "",
    ...(snapshot.notes.length === 0
      ? ["- источники доступны, деградации не было"]
      : snapshot.notes.map((note) => `- ${note}`)),
    "",
  ].join("\n");
}

async function renderSeoTagsReport(
  ctx: JobContext,
  store: DomainStore,
  reportKind: string,
): Promise<HandlerResult> {
  const run = await ctx.queue.getRun(ctx.job.runId);
  const manifest = run?.manifest ?? {};
  const seo = manifestSeoTags(manifest);
  if (seo === null) {
    throw new JobError(
      "validation",
      "report_render: нет данных SEO-тегов — шаг seo_tags не выполнялся или упал",
    );
  }

  const rows = seo.rows ?? [];
  const findings = await store.listFindings(ctx.job.runId);
  const generatedAt = new Date().toISOString();

  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });

  const csvPath = resolve(outputDir, `${reportKind}.csv`);
  const summaryPath = resolve(outputDir, `${reportKind}-summary.md`);
  const workbookPath = resolve(outputDir, `${reportKind}.xlsx`);

  writeFileSync(csvPath, buildCsv(seoTagsCsv(rows)), "utf8");
  writeFileSync(summaryPath, buildSeoTagsSummary({ generatedAt, seo, rows, findings }), "utf8");
  writeFileSync(
    workbookPath,
    buildXlsx({
      sheets: [
        { name: "Теги", rows: seoTagsCsv(rows), headerRows: 1 },
        { name: "Дубли", rows: seoTagsDuplicates(seo), headerRows: 1 },
        {
          name: "Находки",
          rows: [
            ["Правило", "Важность", "URL", "Сообщение"],
            ...findings.map((finding) => [
              finding.ruleId,
              finding.severity,
              finding.url ?? "",
              typeof finding.data.message === "string" ? finding.data.message : "",
            ]),
          ],
          headerRows: 1,
        },
      ],
    }),
  );

  const csvReportId = await store.replaceReport(ctx.job.runId, {
    template: `${reportKind}_csv`,
    format: "csv",
    path: csvPath,
    evidenceComplete: false,
  });
  const workbookReportId = await store.replaceReport(ctx.job.runId, {
    template: reportKind,
    format: "xlsx",
    path: workbookPath,
    evidenceComplete: false,
  });

  ctx.log.info("seo tags report rendered", {
    rows: rows.length,
    findings: findings.length,
    csvReportId,
    workbookReportId,
    summaryPath,
  });

  return { completeness: 1 };
}

export interface ReportHandlerOptions {
  /** Часы отчёта (в тестах — фиксированные). */
  now?: () => Date;
}

export function createReportHandler(
  store: DomainStore,
  options: ReportHandlerOptions = {},
): JobHandler {
  const base: JobHandler = {
    id: "report_render",
    kinds: ["report_render"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const reportKindRaw = ctx.job.payload.reportKind ?? ctx.job.payload.template;
      const reportKind = typeof reportKindRaw === "string" ? reportKindRaw : "quick_audit";
      if (!SUPPORTED_KINDS.has(reportKind)) {
        throw new JobError("validation", `report_render: шаблон ${reportKind} не реализован`);
      }

      if (reportKind === "neuro_monitoring") {
        return renderNeuroReport(ctx, store, reportKind, options.now ?? (() => new Date()));
      }

      if (reportKind === "monitoring") {
        return renderMonitoringReport(ctx, store, reportKind);
      }

      if (reportKind === "seo_tags") {
        return renderSeoTagsReport(ctx, store, reportKind);
      }

      if (reportKind === "project_summary") {
        return renderProjectSummaryReport(ctx, store, options.now ?? (() => new Date()));
      }

      if (reportKind === "weekly_digest") {
        return renderWeeklyDigestReport(ctx, store, options.now ?? (() => new Date()));
      }

      const pages = await store.listCrawlPages(ctx.job.runId);
      if (pages.length === 0) {
        throw new JobError("validation", "report_render: нет данных краула для отчёта");
      }

      const findings = await store.listFindings(ctx.job.runId);
      const score = await store.getScore(ctx.job.runId, "seo");
      const run = await ctx.queue.getRun(ctx.job.runId);
      let manifest = run?.manifest ?? {};
      if (reportKind === "quick_audit" && run?.projectId) {
        const graph = await store.getLatestCrawlGraph(run.projectId);
        if (graph?.runId === ctx.job.runId) {
          const sitemap = manifest.sitemap && typeof manifest.sitemap === "object"
            ? manifest.sitemap as Record<string, unknown>
            : {};
          const stringArray = (value: unknown): string[] => Array.isArray(value)
            ? value.filter((entry): entry is string => typeof entry === "string")
            : [];
          const quickAuditInsights = buildQuickAuditInsights({
            pages: pages.map((page) => ({
              url: page.finalUrl ?? page.url,
              status: page.status,
              title: metaString(page.meta, "title"),
              wordCount: metaNumber(page.meta, "wordCount"),
              metaRobots: metaString(page.meta, "metaRobots"),
            })),
            links: graph.links,
            sitemap: {
              onlyInSitemapUrls: stringArray(sitemap.onlyInSitemapUrls),
              onlyInCrawlUrls: stringArray(sitemap.onlyInCrawlUrls),
            },
          });
          await store.updateRunManifest(ctx.job.runId, { quickAuditInsights });
          manifest = { ...manifest, quickAuditInsights };
        }
      }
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

      // F-T2-14: полная диагностика отдаётся ещё и книгой XLSX — один файл
      // со сводкой, страницами, находками, вкладом правил и TO DO.
      let workbookPath: string | null = null;
      let workbookReportId: string | null = null;
      if (reportKind === "full_diagnostics") {
        workbookPath = resolve(outputDir, `${reportKind}.xlsx`);
        writeFileSync(
          workbookPath,
          buildXlsx({
            sheets: buildDiagnosticsSheets({
              host,
              generatedAt,
              pages,
              findings,
              breakdown: breakdownEntries(score),
              score,
              manifest,
            }),
          }),
        );
        workbookReportId = await store.replaceReport(ctx.job.runId, {
          template: `${reportKind}_workbook`,
          format: "xlsx",
          path: workbookPath,
          evidenceComplete: false,
        });
      }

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
      const workbookLinked = workbookReportId
        ? await store.insertReportEvidenceRefs(workbookReportId, [...pageRefs, ...findingRefs])
        : 0;

      ctx.log.info("report rendered", {
        host,
        pages: pages.length,
        findings: findings.length,
        score: score?.value ?? null,
        pagesReportId,
        findingsReportId,
        workbookReportId,
        evidenceRefs: {
          pages: pagesLinked,
          findings: findingsLinked,
          workbook: workbookLinked,
        },
        summaryPath,
        workbookPath,
      });

      return { completeness: 1 };
    },
  };

  return {
    id: base.id,
    kinds: base.kinds,
    async handle(ctx: JobContext): Promise<HandlerResult> {
      const result = await base.handle(ctx);
      const rawKind = ctx.job.payload.reportKind ?? ctx.job.payload.template;
      const reportKind = typeof rawKind === "string" ? rawKind : "quick_audit";
      if (reportKind !== "weekly_digest") {
        await emitRunNotification(ctx, store, {
          kind: "report_ready",
          severity: "info",
          titleRu: `Отчёт готов: ${reportKind}`,
          bodyRu: "Файлы отчёта доступны в результатах запуска и уведомлениях.",
          entityType: "run",
          entityId: ctx.job.runId,
          actionRequired: false,
        });
      }
      return result ?? { completeness: 1 };
    },
  };
}
