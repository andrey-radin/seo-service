import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { JobError, urlDedupKey } from "@seo/shared";
import { AI_BOTS_SEED } from "@seo/db";
import { fetchPage } from "@seo/crawler";
import { RULES } from "@seo/core";
import { openPageLoader, type RenderTransportFactory, type ResolveHost } from "../browser/render-loader";
import {
  auditAiBotAccess,
  resolveBotList,
  type AiBotAccessReport,
} from "./ai-bot-access";
import {
  isGeneratorKind,
  runGenerator,
  type GeneratorThresholds,
} from "./generators";
import { buildHtmlEditorReport } from "./html-editor";
import { computeKpis } from "./kpi";
import { refreshSeoScore } from "./score-refresh";
import { buildRunTodo, optionalProjectId, todoHostFromUrl } from "./todo-build";
import { auditSeoTags, type SeoTagsReport } from "./seo-tags";
import { buildSourceGap, buildSourceGapCsv, SOURCE_GAP_LIMITS } from "./source-gap";
import {
  ACTION_IMPACT_LIMITS,
  buildActionImpact,
  buildActionImpactCsv,
  shiftDay,
  todayKey,
} from "./action-impact";
import {
  PROMPT_RESEARCH_LIMITS,
  buildPromptResearch,
  buildPromptResearchCsv,
} from "./prompt-research";
import {
  BRAND_PERCEPTION_LIMITS,
  buildBrandPerception,
  buildBrandPerceptionCsv,
} from "./brand-perception";
import { toFindingRecords } from "./crawl";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * tool_run (§15): sitemap_audit (F-T1-13), ai_bot_access (F-T1-16),
 * seo_tags (F-T1-10) и generators (F-T1-15). Результат run-scoped и пишется
 * в runs.manifest: отдельной таблицы для tool-результатов §5.2 не предусматривает.
 */

const MAX_SITEMAPS = 20;
const MAX_SITEMAP_URLS = 50_000;

export interface SitemapAuditResult {
  found: boolean;
  sitemaps: string[];
  urlCount: number;
  crawledCount: number;
  inBoth: number;
  onlyInSitemap: number;
  onlyInCrawl: number;
  onlyInSitemapUrls: string[];
  onlyInCrawlUrls: string[];
}

export interface ToolRunHandlerOptions {
  /** Инъекция загрузчика (тесты): по умолчанию реальный fetch с SSRF. */
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  /** Фабрика рендер-транспорта для browser-lane (инъекция в тестах). */
  renderTransportFactory?: RenderTransportFactory;
  resolveHost?: ResolveHost;
}

function locPattern(): RegExp {
  return /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
}

/**
 * F-T2-21 §12.5: URL для SEO-тегов берутся из SERP-шага пайплайна
 * (`manifest.<stepId>` — массив отчётов с `organic`). Дубликаты снимаются по
 * `urlDedupKey`, порядок выдачи сохраняется: первая позиция важнее.
 */
export function urlsFromManifestStep(manifest: Record<string, unknown>, key: string): string[] {
  const items = manifest[key];
  if (!Array.isArray(items)) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const organic = (item as Record<string, unknown>).organic;
    if (!Array.isArray(organic)) continue;
    for (const entry of organic) {
      if (!entry || typeof entry !== "object") continue;
      const url = (entry as Record<string, unknown>).url;
      if (typeof url !== "string" || url.trim().length === 0) continue;
      const dedupKey = urlDedupKey(url);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      urls.push(url);
    }
  }
  return urls;
}

function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex\b/i.test(xml);
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function sitemapLocs(xml: string): string[] {
  const result: string[] = [];
  for (const match of xml.matchAll(locPattern())) {
    const value = decodeXmlEntities(match[1] ?? "").trim();
    if (value) result.push(value);
  }
  return result;
}

export function diffSitemapDetails(
  sitemapUrls: Iterable<string>,
  crawledUrls: Iterable<string>,
): { inBoth: number; onlyInSitemap: number; onlyInCrawl: number; onlyInSitemapUrls: string[]; onlyInCrawlUrls: string[] } {
  const sitemapByKey = new Map<string, string>();
  for (const url of sitemapUrls) {
    try {
      const key = urlDedupKey(url);
      if (!sitemapByKey.has(key)) sitemapByKey.set(key, url);
    } catch {
      continue;
    }
  }
  const crawledByKey = new Map<string, string>();
  for (const url of crawledUrls) {
    try {
      const key = urlDedupKey(url);
      if (!crawledByKey.has(key)) crawledByKey.set(key, url);
    } catch {
      continue;
    }
  }

  let inBoth = 0;
  const onlyInSitemapUrls: string[] = [];
  for (const [key, url] of sitemapByKey) {
    if (crawledByKey.has(key)) inBoth += 1;
    else if (onlyInSitemapUrls.length < 50) onlyInSitemapUrls.push(url);
  }
  const onlyInCrawlUrls: string[] = [];
  for (const [key, url] of crawledByKey) {
    if (!sitemapByKey.has(key) && onlyInCrawlUrls.length < 50) onlyInCrawlUrls.push(url);
  }
  return {
    inBoth,
    onlyInSitemap: sitemapByKey.size - inBoth,
    onlyInCrawl: crawledByKey.size - inBoth,
    onlyInSitemapUrls,
    onlyInCrawlUrls,
  };
}

export function diffSitemapWithCrawl(
  sitemapUrls: Iterable<string>,
  crawledUrls: Iterable<string>,
): { inBoth: number; onlyInSitemap: number; onlyInCrawl: number } {
  const { inBoth, onlyInSitemap, onlyInCrawl } = diffSitemapDetails(sitemapUrls, crawledUrls);
  return { inBoth, onlyInSitemap, onlyInCrawl };
}

async function auditSitemap(
  ctx: JobContext,
  store: DomainStore,
  origin: string,
  loader: typeof fetchPage,
  timeoutMs: number,
  options: { seeds?: string[]; compareWithCrawl?: boolean } = {},
): Promise<SitemapAuditResult> {
  const candidates = new Set<string>([`${origin}/sitemap.xml`, ...(options.seeds ?? [])]);

  try {
    const robots = await loader(`${origin}/robots.txt`, { timeoutMs });
    if (robots.ok) {
      for (const line of robots.body.split(/\r?\n/)) {
        const match = /^\s*sitemap\s*:\s*(\S+)/i.exec(line);
        if (match?.[1]) candidates.add(match[1]);
      }
    }
  } catch (error) {
    ctx.log.warn("sitemap: robots.txt недоступен", {
      origin,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const visited = new Set<string>();
  const queue = [...candidates];
  const usedSitemaps: string[] = [];
  const pageUrls = new Set<string>();

  while (queue.length > 0 && usedSitemaps.length < MAX_SITEMAPS) {
    const url = queue.shift();
    if (!url || visited.has(url)) continue;
    visited.add(url);

    let loaded;
    try {
      loaded = await loader(url, { timeoutMs, maxBytes: 8 * 1024 * 1024 });
    } catch (error) {
      ctx.log.warn("sitemap: не удалось прочитать", {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!loaded.ok) continue;
    usedSitemaps.push(url);

    const locs = sitemapLocs(loaded.body);
    if (isSitemapIndex(loaded.body)) {
      for (const child of locs) {
        if (usedSitemaps.length + queue.length >= MAX_SITEMAPS) break;
        if (!visited.has(child)) queue.push(child);
      }
      continue;
    }
    for (const loc of locs) {
      if (pageUrls.size >= MAX_SITEMAP_URLS) break;
      pageUrls.add(loc);
    }
  }

  const compare = options.compareWithCrawl !== false;
  const crawled = compare ? await store.listCrawlPages(ctx.job.runId) : [];
  const crawledUrls = crawled.map((page) => page.finalUrl ?? page.url);
  const diff = compare
    ? diffSitemapDetails(pageUrls, crawledUrls)
    : { inBoth: 0, onlyInSitemap: 0, onlyInCrawl: 0, onlyInSitemapUrls: [] as string[], onlyInCrawlUrls: [] as string[] };

  return {
    found: pageUrls.size > 0,
    sitemaps: usedSitemaps,
    urlCount: pageUrls.size,
    crawledCount: crawled.length,
    ...diff,
  };
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function payloadFlag(payload: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = payload[key];
  return typeof value === "boolean" ? value : fallback;
}

/** Целое из payload в границах [min, max], иначе fallback. */
function boundedPayloadInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.trunc(value)))
    : fallback;
}

async function runAiBotAccess(
  ctx: JobContext,
  store: DomainStore,
  loader: typeof fetchPage,
  timeoutMs: number,
): Promise<AiBotAccessReport> {
  let url = payloadString(ctx.job.payload, "url");
  if (!url) {
    const projectId = payloadString(ctx.job.payload, "projectId");
    const domain = projectId ? await store.getProjectDomain(projectId) : null;
    if (domain) url = domain.includes("://") ? domain : `https://${domain}`;
  }
  if (!url) {
    throw new JobError("validation", "tool_run: ai_bot_access требует payload.url или projectId с доменом");
  }

  const dictionary = await store.getDictionary("ai_bots");
  const bots = resolveBotList(dictionary?.entries, AI_BOTS_SEED);
  const scoring = await store.getActiveScoringConfig();
  const crawled = await store.listCrawlPages(ctx.job.runId);
  const crawlUrls = crawled.map((page) => page.finalUrl ?? page.url);

  return auditAiBotAccess(
    {
      url,
      checkLlmsTxt: payloadFlag(ctx.job.payload, "checkLlmsTxt", true),
      fetchWithBotUa: payloadFlag(ctx.job.payload, "fetchWithBotUa", false),
      bots,
      crawlUrls,
      llmsTxtMaxBytes: scoring?.thresholds.llmsTxtMaxBytes,
    },
    { loader, timeoutMs },
  );
}

export function createToolRunHandler(
  store: DomainStore,
  handlerOptions: ToolRunHandlerOptions = {},
): JobHandler {
  const loader = handlerOptions.fetchPageImpl ?? fetchPage;
  const timeoutMs = handlerOptions.timeoutMs ?? 20_000;

  return {
    id: "tool_run",
    kinds: ["tool_run"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const toolId = ctx.job.payload.toolId;

      if (toolId === "ai_bot_access") {
        const report = await runAiBotAccess(ctx, store, loader, timeoutMs);
        await store.updateRunManifest(ctx.job.runId, { aiBotAccess: report });
        ctx.log.info("ai bot access finished", {
          origin: report.origin,
          robotsFound: report.robotsFound,
          blocked: report.blockedCount,
          unknown: report.unknownCount,
          llmsTxtFound: report.llmsTxt?.found ?? null,
          llmsTxtValid: report.llmsTxt?.valid ?? null,
        });
        return { completeness: 1 };
      }

      if (toolId === "seo_tags") {
        const pageLoader = await openPageLoader({
          kind: "seo_tags",
          lane: ctx.job.lane,
          renderJs: ctx.job.payload.renderJs,
          ...(handlerOptions.fetchPageImpl ? { fetchPageImpl: handlerOptions.fetchPageImpl } : {}),
          ...(handlerOptions.renderTransportFactory
            ? { renderTransportFactory: handlerOptions.renderTransportFactory }
            : {}),
          ...(handlerOptions.resolveHost ? { resolveHost: handlerOptions.resolveHost } : {}),
        });
        try {

        const rawUrls = ctx.job.payload.urls;
        const explicit = Array.isArray(rawUrls)
          ? rawUrls.filter((value): value is string => typeof value === "string" && value.length > 0)
          : [];
        const urlsFromStep = payloadString(ctx.job.payload, "urlsFromStep");
        let urls = explicit;
        if (urls.length === 0 && urlsFromStep !== null) {
          const run = await ctx.queue.getRun(ctx.job.runId);
          urls = urlsFromManifestStep(run?.manifest ?? {}, urlsFromStep);
        }
        if (urls.length === 0) {
          // F-T2-21 §12.5: пустой SERP — не ошибка пайплайна, а честный
          // «нечего проверять». Явно переданный пустой список URL — ошибка.
          if (urlsFromStep === null) {
            throw new JobError("validation", "tool_run: seo_tags требует непустой payload.urls");
          }
          const empty: SeoTagsReport = {
            checkedAt: new Date().toISOString(),
            urlCount: 0,
            checked: 0,
            failed: 0,
            rows: [],
            ownRows: [],
            recommendations: [],
            findingsCount: 0,
            duplicates: { titles: [], descriptions: [] },
            generation: { enabled: false, template: null, note: null, rows: [] },
            notes: [
              `SERP-шаг «${urlsFromStep}» не дал URL — теги не проверялись (пустая выдача не выдаётся за результат)`,
            ],
          };
          await store.updateRunManifest(ctx.job.runId, { seoTags: empty });
          ctx.log.warn("seo tags: нет URL из SERP-шага", { urlsFromStep });
          return { completeness: 0 };
        }

        const template = payloadString(ctx.job.payload, "template");
        const ownUrls = Array.isArray(ctx.job.payload.ownUrls)
          ? ctx.job.payload.ownUrls.filter((value): value is string => typeof value === "string" && value.length > 0)
          : [];
        const scoring = await store.getActiveScoringConfig();
        const result = await auditSeoTags(
          {
            urls,
            ownUrls,
            template,
            generate: payloadFlag(ctx.job.payload, "generate", false),
            thresholds: scoring?.thresholds ?? {},
          },
          { loader: pageLoader.loader, timeoutMs },
        );

        await store.replaceFindings(
          ctx.job.runId,
          RULES.map((rule) => rule.id),
          toFindingRecords(result.findings),
        );
        await store.updateRunManifest(ctx.job.runId, { seoTags: result.report });

        ctx.log.info("seo tags finished", {
          urls: result.report.urlCount,
          checked: result.report.checked,
          failed: result.report.failed,
          findings: result.report.findingsCount,
          duplicateTitles: result.report.duplicates.titles.length,
          duplicateDescriptions: result.report.duplicates.descriptions.length,
          ownPages: result.report.ownRows.length,
          recommendations: result.report.recommendations.length,
          generated: result.report.generation.rows.length,
        });

        return { completeness: 1 };
        } finally {
          await pageLoader.close();
        }
      }

      if (toolId === "html_editor") {
        const report = buildHtmlEditorReport(ctx.job.payload);
        await store.updateRunManifest(ctx.job.runId, { htmlEditor: report });
        ctx.log.info("html editor finished", {
          mode: report.mode,
          changed: report.changed,
          removedTags: report.removedTags.length,
          removedAttributes: report.removedAttributes.length,
          blockedUrls: report.blockedUrls.length,
          outputBytes: report.outputBytes,
        });
        return { completeness: 1 };
      }

      if (toolId === "generators") {
        const kind = ctx.job.payload.kind;
        if (!isGeneratorKind(kind)) {
          throw new JobError("validation", "tool_run: generators требует payload.kind (robots|sitemap|jsonld|utm|snippet_preview)");
        }
        const domain = payloadString(ctx.job.payload, "domain");
        if (!domain) {
          throw new JobError("validation", "tool_run: generators требует payload.domain");
        }
        const rawParams = ctx.job.payload.params;
        const params =
          rawParams !== null && typeof rawParams === "object" && !Array.isArray(rawParams)
            ? (rawParams as Record<string, unknown>)
            : {};

        const scoring = await store.getActiveScoringConfig();
        const thresholds: GeneratorThresholds = {
          titleMaxPx: scoring?.thresholds.titleMaxPx ?? 580,
          descriptionMaxPx: scoring?.thresholds.descriptionMaxPx ?? 990,
        };

        const report = runGenerator({ kind, domain, params, thresholds });
        await store.updateRunManifest(ctx.job.runId, { generators: report });
        ctx.log.info("generator finished", {
          kind,
          domain,
          warnings: report.warnings.length,
          truncated: report.preview?.titleTruncated ?? null,
        });
        return { completeness: 1 };
      }

      if (toolId === "score_refresh") {
        const report = await refreshSeoScore(store, ctx.job.runId);
        await store.updateRunManifest(ctx.job.runId, { scoreRefresh: report });
        ctx.log.info("score refreshed", {
          value: report.value,
          crawlablePages: report.crawlablePages,
          findings: report.findings,
          rules: report.rules,
        });
        return { completeness: 1 };
      }

      if (toolId === "todo_build") {
        const projectId = optionalProjectId(ctx.job.payload);
        const pages = await store.listCrawlPages(ctx.job.runId, 1);
        const host = todoHostFromUrl(pages[0]?.url ?? projectId ?? "unknown");
        const report = await buildRunTodo(store, {
          runId: ctx.job.runId,
          projectId,
          host,
        });
        await store.updateRunManifest(ctx.job.runId, {
          todo: {
            host: report.host,
            totalFindings: report.totalFindings,
            tasks: report.tasks,
            persisted: report.persisted,
            checkedAt: new Date().toISOString(),
          },
        });
        ctx.log.info("todo built", {
          host: report.host,
          findings: report.totalFindings,
          tasks: report.tasks.length,
          persisted: report.persisted,
        });
        return { completeness: 1 };
      }

      if (toolId === "kpi_calculator") {
        const metrics = ctx.job.payload.metrics;
        if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) {
          throw new JobError("validation", "tool_run: kpi_calculator требует payload.metrics");
        }
        const kpis = computeKpis(metrics as Record<string, number>);
        await store.updateRunManifest(ctx.job.runId, {
          kpi: { count: kpis.length, calculated: kpis.filter((item) => item.value !== null).length, items: kpis },
        });
        return { completeness: 1 };
      }

      if (toolId === "url_groups") {
        const { projectId, name, urls, keywordIds } = ctx.job.payload;
        if (typeof projectId !== "string" || typeof name !== "string" || !Array.isArray(urls)) {
          throw new JobError("validation", "tool_run: url_groups требует projectId, name, urls");
        }
        const group = await store.upsertUrlGroup({
          projectId,
          name,
          urls: urls.filter((item): item is string => typeof item === "string"),
          keywordIds: Array.isArray(keywordIds)
            ? keywordIds.filter((item): item is string => typeof item === "string")
            : [],
        });
        await store.updateRunManifest(ctx.job.runId, { urlGroup: group });
        return { completeness: 1 };
      }

      if (toolId === "project_events") {
        const { projectId, date, title, kind, description, urlGroupId } = ctx.job.payload;
        if (
          typeof projectId !== "string" ||
          typeof date !== "string" ||
          typeof title !== "string" ||
          typeof kind !== "string"
        ) {
          throw new JobError("validation", "tool_run: project_events требует projectId, date, title, kind");
        }
        const id = await store.createProjectEvent({
          projectId,
          date,
          title,
          kind: kind as "edit" | "release" | "campaign" | "external" | "todo_done",
          ...(typeof description === "string" ? { description } : {}),
          ...(typeof urlGroupId === "string" ? { urlGroupId } : {}),
        });
        await store.updateRunManifest(ctx.job.runId, { projectEvent: { id } });
        return { completeness: 1 };
      }

      if (toolId === "source_gap") {
        const projectId = payloadString(ctx.job.payload, "projectId");
        if (!projectId) throw new JobError("validation", "tool_run: source_gap требует projectId");
        const periodDays = boundedPayloadInt(ctx.job.payload.periodDays, SOURCE_GAP_LIMITS.defaultPeriodDays, 1, 180);
        const minAppearances = boundedPayloadInt(ctx.job.payload.minAppearances, SOURCE_GAP_LIMITS.defaultMinAppearances, 1, 50);
        const limit = boundedPayloadInt(ctx.job.payload.limit, SOURCE_GAP_LIMITS.defaultLimit, 1, 100);
        const engines = Array.isArray(ctx.job.payload.engines)
          ? ctx.job.payload.engines.filter((value): value is string => typeof value === "string" && value.length > 0)
          : [];
        const promptSetId = payloadString(ctx.job.payload, "promptSetId");
        const since = new Date(Date.now() - periodDays * 86_400_000);
        const checks = await store.listAiChecks({
          projectId,
          since,
          statuses: ["ok"],
          ...(engines.length > 0 ? { engines } : {}),
          ...(promptSetId ? { setId: promptSetId } : {}),
          limit: SOURCE_GAP_LIMITS.maxChecks,
        });
        const [projectDomain, sets] = await Promise.all([
          store.getProjectDomain(projectId),
          store.listNeuroPromptSets(projectId),
        ]);
        const report = buildSourceGap(projectId, checks, {
          periodDays,
          projectDomain,
          ourDomains: sets.map((set) => set.domain),
          competitorDomains: sets.flatMap((set) => set.competitors ?? []),
          minAppearances,
          limit,
        });
        let createdActions = 0;
        if (ctx.job.payload.createActions === true && report.gapDomains.length > 0) {
          createdActions = await store.upsertTodoTasks({
            projectId,
            runId: ctx.job.runId,
            tasks: report.gapDomains.slice(0, 20).map((row, index) => ({
              taskKey: `source_gap:${row.domain}`,
              sourceKind: "source_gap",
              sourceRef: row.domain,
              ruleId: "source_gap",
              scope: "site",
              scopeRef: row.domain,
              titleRu: `Добиться упоминания на ${row.domain}: цитируется в ${row.missedChecks} ИИ-ответах без нас`,
              impact: 4,
              effort: 3,
              priority: Math.max(1, 5 - index * 0.2),
              affected: row.exampleUrls.length > 0 ? row.exampleUrls : [`https://${row.domain}`],
            })),
          });
        }
        const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "source-gap.csv");
        writeFileSync(csvPath, buildSourceGapCsv(report), "utf8");
        const reportId = await store.replaceReport(ctx.job.runId, {
          template: "source_gap",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(ctx.job.runId, {
          sourceGap: { ...report, csvPath, reportId, createdActions },
        });
        ctx.log.info("source gap finished", {
          checks: report.checks.total,
          withoutUs: report.checks.withoutUs,
          gaps: report.gapDomains.length,
          sources: report.sourcesSeen,
        });
        return { completeness: checks.length === 0 ? 0 : 1 };
      }

      if (toolId === "action_impact") {
        const projectId = payloadString(ctx.job.payload, "projectId");
        if (!projectId) throw new JobError("validation", "tool_run: action_impact требует projectId");
        const periodDays = boundedPayloadInt(ctx.job.payload.periodDays, ACTION_IMPACT_LIMITS.defaultPeriodDays, 1, 365);
        const windowDays = boundedPayloadInt(ctx.job.payload.windowDays, ACTION_IMPACT_LIMITS.defaultWindowDays, 1, 30);
        const limit = boundedPayloadInt(ctx.job.payload.limit, ACTION_IMPACT_LIMITS.defaultLimit, 1, 50);
        const now = new Date();
        const since = shiftDay(todayKey(now), -periodDays);
        const events = await store.listProjectEvents({
          projectId,
          since,
          limit: ACTION_IMPACT_LIMITS.maxEvents,
        });
        const [positions, neuro, traffic] = await Promise.all([
          store.listPositionSnapshots({ projectId, windowDays: periodDays + windowDays }),
          store.listNeuroMetricsDaily({ projectId, since, limit: 5_000 }),
          store.listTrafficDaily(projectId, { from: since, to: todayKey(now) }),
        ]);
        const report = buildActionImpact(
          projectId,
          events.map((event) => ({
            id: event.id,
            date: event.date,
            kind: event.kind,
            title: event.title,
          })),
          { positions, neuro, traffic },
          { periodDays, windowDays, limit, now: () => now },
        );
        const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "action-impact.csv");
        writeFileSync(csvPath, buildActionImpactCsv(report), "utf8");
        const reportId = await store.replaceReport(ctx.job.runId, {
          template: "action_impact",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(ctx.job.runId, { actionImpact: { ...report, csvPath, reportId } });
        ctx.log.info("action impact finished", {
          actions: report.actions,
          withData: report.withData,
        });
        return { completeness: report.actions === 0 ? 0 : report.withData / report.actions };
      }

      if (toolId === "prompt_research") {
        const projectId = payloadString(ctx.job.payload, "projectId");
        const keywordSetId = payloadString(ctx.job.payload, "keywordSetId");
        if (!projectId || !keywordSetId) {
          throw new JobError("validation", "tool_run: prompt_research требует projectId и keywordSetId");
        }
        const region = payloadString(ctx.job.payload, "region") ?? "213";
        const brand = payloadString(ctx.job.payload, "brand");
        const promptsPerCluster = boundedPayloadInt(
          ctx.job.payload.promptsPerCluster,
          PROMPT_RESEARCH_LIMITS.defaultPromptsPerCluster,
          1,
          PROMPT_RESEARCH_LIMITS.maxPromptsPerCluster,
        );
        const phrases = await store.listKeywordsBySet(
          keywordSetId,
          projectId,
          PROMPT_RESEARCH_LIMITS.maxPhrases,
        );
        const frequencies = await store.listWordstatFrequencies({
          phrases: phrases.map((row) => row.phrase),
          region,
        });
        const report = buildPromptResearch(projectId, phrases, frequencies, {
          keywordSetId,
          brand,
          region,
          promptsPerCluster,
        });

        let savedSetId: string | null = null;
        let savedPrompts = 0;
        if (ctx.job.payload.saveAsSet === true) {
          const domain = await store.getProjectDomain(projectId);
          if (!domain) {
            throw new JobError(
              "validation",
              "tool_run: prompt_research saveAsSet требует домен проекта",
            );
          }
          const setName = payloadString(ctx.job.payload, "setName") ?? `Промпты ${todayKey()}`;
          savedSetId = await store.createNeuroPromptSet({
            projectId,
            name: setName,
            brand: brand ?? domain,
            domain,
            region,
            language: "ru",
          });
          const prompts = report.clusters.flatMap((cluster) =>
            cluster.prompts.map((prompt, index) => ({
              text: prompt.text,
              intentName: cluster.leaderPhrase,
              intentTag: prompt.intent,
              priority: index,
            })),
          );
          if (prompts.length > 0) {
            const saved = await store.upsertNeuroPrompts(savedSetId, prompts);
            savedPrompts = saved.length;
          }
        }

        const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "prompt-research.csv");
        writeFileSync(csvPath, buildPromptResearchCsv(report), "utf8");
        const reportId = await store.replaceReport(ctx.job.runId, {
          template: "prompt_research",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(ctx.job.runId, {
          promptResearch: { ...report, setId: savedSetId, savedPrompts, csvPath, reportId },
        });
        ctx.log.info("prompt research finished", {
          phrases: report.totals.phrases,
          clusters: report.totals.clusters,
          prompts: report.totals.prompts,
          withFrequency: report.totals.withFrequency,
          savedSetId,
        });
        return { completeness: report.totals.phrases === 0 ? 0 : 1 };
      }

      if (toolId === "brand_perception") {
        const projectId = payloadString(ctx.job.payload, "projectId");
        if (!projectId) throw new JobError("validation", "tool_run: brand_perception требует projectId");
        const periodDays = boundedPayloadInt(
          ctx.job.payload.periodDays,
          BRAND_PERCEPTION_LIMITS.defaultPeriodDays,
          1,
          180,
        );
        const minMentions = boundedPayloadInt(ctx.job.payload.minMentions, 1, 1, 10);
        const limit = boundedPayloadInt(ctx.job.payload.limit, BRAND_PERCEPTION_LIMITS.defaultLimit, 1, 100);
        const engines = Array.isArray(ctx.job.payload.engines)
          ? ctx.job.payload.engines.filter((value): value is string => typeof value === "string" && value.length > 0)
          : [];
        const since = new Date(Date.now() - periodDays * 86_400_000);
        const checks = await store.listAiChecks({
          projectId,
          since,
          statuses: ["ok"],
          ...(engines.length > 0 ? { engines } : {}),
          limit: BRAND_PERCEPTION_LIMITS.maxChecks,
        });
        const [domain, sets] = await Promise.all([
          store.getProjectDomain(projectId),
          store.listNeuroPromptSets(projectId),
        ]);
        const brand = sets.find((set) => set.brand.trim().length > 0)?.brand ?? null;
        const report = buildBrandPerception(projectId, checks, {
          periodDays,
          brand,
          domain,
          minMentions,
          limit,
        });
        const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "brand-perception.csv");
        writeFileSync(csvPath, buildBrandPerceptionCsv(report), "utf8");
        const reportId = await store.replaceReport(ctx.job.runId, {
          template: "brand_perception",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(ctx.job.runId, { brandPerception: { ...report, csvPath, reportId } });
        ctx.log.info("brand perception finished", {
          checks: report.checks.total,
          mentioning: report.checks.mentioning,
          claims: report.claims.length,
          negative: report.sentiment.negative,
        });
        return { completeness: checks.length === 0 ? 0 : 1 };
      }

      if (toolId !== "sitemap_audit") {
        throw new JobError(
          "validation",
          `tool_run: инструмент ${typeof toolId === "string" ? toolId : "<none>"} не реализован`,
        );
      }

      const pages = await store.listCrawlPages(ctx.job.runId, 1);
      const first = pages[0];

      let origin: string | null = null;
      if (first) {
        try {
          origin = new URL(first.url).origin;
        } catch {
          origin = null;
        }
      }
      if (!origin) {
        // Standalone-запуск без краула: origin из url/sitemapUrl или домена проекта.
        const explicit = payloadString(ctx.job.payload, "url")
          ?? payloadString(ctx.job.payload, "sitemapUrl");
        const projectId = payloadString(ctx.job.payload, "projectId");
        const domain = projectId ? await store.getProjectDomain(projectId) : null;
        const base = explicit
          ?? (domain ? (domain.includes("://") ? domain : `https://${domain}`) : null);
        if (base) {
          try {
            origin = new URL(base).origin;
          } catch {
            origin = null;
          }
        }
      }
      if (!origin) {
        throw new JobError(
          "validation",
          "tool_run: sitemap_audit требует результатов краула, payload.url/sitemapUrl или projectId с доменом",
        );
      }

      const sitemapUrl = payloadString(ctx.job.payload, "sitemapUrl");
      const result = await auditSitemap(ctx, store, origin, loader, timeoutMs, {
        ...(sitemapUrl ? { seeds: [sitemapUrl] } : {}),
        compareWithCrawl: payloadFlag(ctx.job.payload, "compareWithCrawl", false),
      });
      await store.updateRunManifest(ctx.job.runId, {
        sitemap: { origin, ...result, checkedAt: new Date().toISOString() },
      });

      ctx.log.info("sitemap audit finished", { origin, ...result });

      return { completeness: 1 };
    },
  };
}
