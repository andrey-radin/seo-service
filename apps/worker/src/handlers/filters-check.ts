import {
  analyzeText,
  computePriority,
  evaluateFilters,
  extractPageFacts,
  isRussianPage,
  type DailyPoint,
  type FilterAssessment,
  type FilterSignalId,
  type FilterSignalResult,
  type FilterTextPage,
} from "@seo/core";
import type { CrawlPageRow, FilterCheckRecord, FilterCheckRow, TodoTaskUpsertRecord } from "@seo/db";
import { JobError } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import { createEvidenceHtmlReader } from "./extra-audit";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T2-17 §17.4 «Фильтры Яндекса: панель признаков».
 *
 * Обработчик не делает сетевых запросов: трафик и показы берутся из уже
 * синхронизированных `traffic_daily`/`webmaster_daily`, текст — из evidence
 * последнего краула проекта, ИКС — из `domain_facts`. Поэтому кредитов 0.
 *
 * Панель не ставит диагноз. Вердикт формулируется как «признаки X (уверенность
 * N%)»; при нехватке данных честно пишется «недостаточно данных», а не
 * «фильтра нет».
 */

export const FILTERS_LIMITS = {
  /** Сколько страниц краула вообще смотреть (порядок краула сохраняется). */
  maxCrawlPages: 500,
  /** Сколько страниц разбирать текстом за запуск. */
  maxTextPages: 20,
  concurrency: 4,
  /** §17.4: одна и та же цель не перепроверяется чаще, чем раз в 7 дней. */
  dedupDays: 7,
  maxTodoTasks: 3,
} as const;

const DAY_MS = 86_400_000;
const SITE_KEY = "\u0000site";

export interface FiltersHandlerOptions {
  /** Корень CAS; по умолчанию `env.EVIDENCE_DIR`. */
  evidenceDir?: string;
  /** Чтение HTML по sha256 evidence-объекта (в тестах подменяется). */
  readEvidenceHtml?: (ref: string) => Promise<string | null>;
  maxCrawlPages?: number;
  maxTextPages?: number;
  now?: () => Date;
}

export interface FiltersCheckEntry {
  url: string | null;
  verdict: string;
  /** 0..100 (в БД — numeric(5,2)). */
  confidence: number;
  /** Доля проверенной панели 0..1. */
  coverage: number;
  triggered: FilterSignalId[];
  signals: FilterSignalResult[];
  baseline: Record<string, unknown>;
  deduped: boolean;
  checkedAt: string;
  checkId: string | null;
}

export interface FiltersReport {
  checkedAt: string;
  projectId: string;
  sourceRunId: string | null;
  periodDays: number;
  entries: FiltersCheckEntry[];
  todoCreated: number;
  pages: {
    total: number;
    audited: number;
    /** Страницы на другом языке: метрики §17.11 к ним неприменимы. */
    skippedForeignLang: number;
    skippedNoEvidence: number;
    skippedNonHtml: number;
    skippedUnreadable: number;
    /** Страницы, не попавшие в текстовый разбор из-за лимита. */
    truncated: number;
  };
  notes: string[];
  limits: { maxTextPages: number; dedupDays: number };
}

function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function payloadUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const url = item.trim();
    if (url.length === 0 || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

function payloadPeriodDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 28;
  return Math.min(365, Math.max(7, Math.round(value)));
}

function isHtmlResponse(status: number | null, meta: Record<string, unknown>): boolean {
  if (status !== null && (status < 200 || status >= 400)) return false;
  const contentType = typeof meta.contentType === "string" ? meta.contentType : null;
  if (contentType !== null && !/html|xhtml/i.test(contentType)) return false;
  return true;
}

/** Доля кириллицы среди букв: метрики §17.11 применимы только к русскому тексту. */
export function cyrillicShareOf(text: string): number {
  let cyrillic = 0;
  let letters = 0;
  for (const char of text) {
    if (!/\p{L}/u.test(char)) continue;
    letters += 1;
    if (/[\u0400-\u04FF]/u.test(char)) cyrillic += 1;
  }
  return letters === 0 ? 0 : cyrillic / letters;
}

function matchesUrls(pageUrl: string, finalUrl: string | null, urls: readonly string[]): boolean {
  if (urls.length === 0) return true;
  return urls.some((raw) => {
    const target = raw.trim();
    if (target.length === 0) return false;
    if (pageUrl === target || finalUrl === target) return true;
    return pageUrl.startsWith(target) || (finalUrl?.startsWith(target) ?? false);
  });
}

type TextPageResult =
  | { kind: "ok"; page: FilterTextPage }
  | { kind: "unreadable" };

interface TextPagesResult {
  pages: FilterTextPage[];
  eligible: number;
  skippedNoEvidence: number;
  skippedNonHtml: number;
  skippedUnreadable: number;
}

async function collectTextPages(
  crawlPages: readonly CrawlPageRow[],
  urls: readonly string[],
  readHtml: (ref: string) => Promise<string | null>,
  maxTextPages: number,
  signal: AbortSignal,
): Promise<TextPagesResult> {
  let skippedNoEvidence = 0;
  let skippedNonHtml = 0;
  const eligible: CrawlPageRow[] = [];

  for (const page of crawlPages) {
    if (!matchesUrls(page.url, page.finalUrl, urls)) continue;
    if (!isHtmlResponse(page.status, page.meta)) {
      skippedNonHtml += 1;
      continue;
    }
    if (page.evidenceRef === null) {
      skippedNoEvidence += 1;
      continue;
    }
    eligible.push(page);
  }

  const selected = eligible.slice(0, maxTextPages);
  const results = await mapWithConcurrency(
    selected,
    FILTERS_LIMITS.concurrency,
    async (page): Promise<TextPageResult> => {
      if (signal.aborted) throw new JobError("cancelled", "filters_check aborted");
      const ref = page.evidenceRef;
      if (ref === null) return { kind: "unreadable" };
      const html = await readHtml(ref);
      if (html === null) return { kind: "unreadable" };
      try {
        const facts = extractPageFacts(html, page.url);
        return {
          kind: "ok",
          page: {
            url: page.url,
            title: facts.title,
            wordCount: facts.wordCount,
            lang: facts.lang,
            cyrillicShare: cyrillicShareOf(facts.text),
            metrics: analyzeText(facts.text),
            // ТОП-10 нет: плотность сравнивать не с чем, признак будет unavailable.
            topLemmaShare: null,
          },
        };
      } catch {
        return { kind: "unreadable" };
      }
    },
  );

  const pages: FilterTextPage[] = [];
  let skippedUnreadable = 0;
  for (const result of results) {
    if (result.kind === "ok") pages.push(result.page);
    else skippedUnreadable += 1;
  }

  return {
    pages,
    eligible: eligible.length,
    skippedNoEvidence,
    skippedNonHtml,
    skippedUnreadable,
  };
}

function storedSignals(value: Record<string, unknown>): FilterSignalResult[] {
  const raw = value.signals;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is FilterSignalResult =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as { id?: unknown }).id === "string" &&
      typeof (item as { titleRu?: unknown }).titleRu === "string",
  );
}

function storedNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function storedTriggered(value: Record<string, unknown>, signals: readonly FilterSignalResult[]): FilterSignalId[] {
  const raw = value.triggered;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is FilterSignalId => typeof item === "string");
  }
  return signals.filter((signal) => signal.status === "triggered").map((signal) => signal.id);
}

function entryFromStored(row: FilterCheckRow): FiltersCheckEntry {
  const signals = storedSignals(row.signals);
  return {
    url: row.url,
    verdict: row.verdict,
    confidence: row.confidence,
    coverage: storedNumber(row.signals.coverage, 0),
    triggered: storedTriggered(row.signals, signals),
    signals,
    baseline: row.baseline,
    deduped: true,
    checkedAt: row.checkedAt.toISOString(),
    checkId: row.id,
  };
}

function entryFromAssessment(url: string | null, assessment: FilterAssessment): FiltersCheckEntry {
  return {
    url,
    verdict: assessment.verdict,
    confidence: assessment.confidencePct,
    coverage: assessment.coverage,
    triggered: assessment.triggered,
    signals: assessment.signals,
    baseline: assessment.baseline,
    deduped: false,
    checkedAt: assessment.checkedAt,
    checkId: null,
  };
}

function recordFromAssessment(
  projectId: string,
  url: string | null,
  assessment: FilterAssessment,
  checkedAt: Date,
): FilterCheckRecord {
  return {
    projectId,
    url,
    signals: {
      version: assessment.version,
      signals: assessment.signals,
      triggered: assessment.triggered,
      coverage: assessment.coverage,
    },
    verdict: assessment.verdict,
    confidence: assessment.confidencePct,
    baseline: assessment.baseline,
    checkedAt,
  };
}

export function createFiltersHandler(
  store: DomainStore,
  options: FiltersHandlerOptions = {},
): JobHandler {
  return {
    id: "filters_check",
    kinds: ["filters_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "filters_check: панель считается по сохранённым данным — service-lane",
        );
      }

      const payload = ctx.job.payload;
      const projectId = payload.projectId;
      if (typeof projectId !== "string" || projectId.length === 0) {
        throw new JobError("validation", "filters_check: нужен payload.projectId");
      }
      const periodDays = payloadPeriodDays(payload.periodDays);
      const urls = payloadUrls(payload.urls);
      const now = options.now?.() ?? new Date();
      const maxCrawlPages = options.maxCrawlPages ?? FILTERS_LIMITS.maxCrawlPages;
      const maxTextPages = options.maxTextPages ?? FILTERS_LIMITS.maxTextPages;

      const readHtml =
        options.readEvidenceHtml ??
        createEvidenceHtmlReader(options.evidenceDir ?? ctx.env.EVIDENCE_DIR);

      const fromKey = toDayKey(addDays(now, -(periodDays + 28 + 365 + 7)));
      const toKey = toDayKey(now);

      const [trafficRows, webmasterRows, domain, graph] = await Promise.all([
        store.listTrafficDaily(projectId, { from: fromKey, to: toKey, source: "metrika" }),
        store.listWebmasterDaily(projectId, { from: fromKey, to: toKey }),
        store.getProjectDomain(projectId),
        store.getLatestCrawlGraph(projectId),
      ]);

      const facts = domain ? await store.listDomainFacts([domain]) : [];
      const iks = facts[0]?.iks ?? null;

      const traffic: DailyPoint[] = trafficRows.map((row) => ({
        date: row.date,
        value: row.sessions,
      }));
      const impressions: DailyPoint[] = webmasterRows.map((row) => ({
        date: row.date,
        value: row.impressions,
      }));

      let crawlPages: CrawlPageRow[] = [];
      if (graph !== null) {
        crawlPages = await store.listCrawlPages(graph.runId, maxCrawlPages);
      }

      const text = await collectTextPages(
        crawlPages,
        urls,
        readHtml,
        maxTextPages,
        ctx.signal,
      );

      const base = { traffic, impressions, iks, periodDays, now };
      const siteAssessment = evaluateFilters({
        ...base,
        pages: text.pages,
        // Провайдера SERP нет: выпадение честно останется unavailable.
        serp: null,
      });

      const targets: Array<{ url: string | null; assessment: FilterAssessment }> =
        urls.length === 0
          ? [{ url: null, assessment: siteAssessment }]
          : urls.map((url) => ({
              url,
              assessment: evaluateFilters({
                ...base,
                pages: text.pages.filter((page) => matchesUrls(page.url, null, [url])),
                serp: null,
              }),
            }));

      const since = new Date(now.getTime() - FILTERS_LIMITS.dedupDays * DAY_MS);
      const recent = await store.listFilterChecks(projectId, { since });
      const recentByTarget = new Map<string, FilterCheckRow>();
      for (const row of recent) {
        const key = row.url ?? SITE_KEY;
        const previous = recentByTarget.get(key);
        if (!previous || row.checkedAt.getTime() > previous.checkedAt.getTime()) {
          recentByTarget.set(key, row);
        }
      }

      const entries: FiltersCheckEntry[] = [];
      const records: FilterCheckRecord[] = [];
      for (const target of targets) {
        const previous = recentByTarget.get(target.url ?? SITE_KEY);
        if (previous) {
          entries.push(entryFromStored(previous));
          continue;
        }
        entries.push(entryFromAssessment(target.url, target.assessment));
        records.push(recordFromAssessment(projectId, target.url, target.assessment, now));
      }

      await store.saveFilterChecks(records);

      const todoCandidates: TodoTaskUpsertRecord[] = [];
      for (const entry of entries) {
        if (entry.deduped) continue;
        for (const signal of entry.signals) {
          if (signal.status !== "triggered" || (signal.strength ?? 0) < 0.5) continue;
          const scope = entry.url === null ? "site" : "page";
          const scopeRef = entry.url ?? projectId;
          todoCandidates.push({
            taskKey: `filters:${signal.id}:${scopeRef}`,
            sourceKind: "filters_check",
            sourceRef: entry.url,
            ruleId: `filter_${signal.id}`,
            scope,
            scopeRef,
            titleRu: `Проверить признак фильтра: ${signal.titleRu}`,
            impact: 7,
            effort: 5,
            priority: computePriority(7, 5),
            affected: entry.url === null ? [] : [entry.url],
          });
        }
      }
      const todo = todoCandidates.slice(0, FILTERS_LIMITS.maxTodoTasks);
      const todoCreated = await store.upsertTodoTasks({
        projectId,
        runId: ctx.job.runId,
        tasks: todo,
      });

      const dedupedCount = entries.filter((entry) => entry.deduped).length;
      const foreignLang = text.pages.filter((page) => !isRussianPage(page)).length;
      const notes = [...siteAssessment.notes];
      if (graph === null) {
        notes.push("у проекта нет краула — текстовая часть панели не проверялась");
      }
      if (crawlPages.length === 0) {
        notes.push("в последнем крауле нет страниц — ББ-текст не оценён");
      }
      if (text.pages.length === 0 && crawlPages.length > 0) {
        notes.push("ни одной страницы с читаемым HTML — ББ-текст не оценён");
      }
      if (foreignLang > 0) {
        notes.push(
          `не на русском: ${foreignLang} страниц — метрики §17.11 к ним неприменимы`,
        );
      }
      if (text.eligible > text.pages.length + text.skippedUnreadable) {
        notes.push(
          `текстом разобрано ${text.pages.length} страниц из ${text.eligible} — лимит ${maxTextPages}`,
        );
      }
      if (dedupedCount > 0) {
        notes.push(
          `дедуп ${FILTERS_LIMITS.dedupDays} дней: ${dedupedCount} целей не перепроверялись`,
        );
      }
      if (todoCreated > 0) {
        notes.push(`в TO DO добавлено задач: ${todoCreated}`);
      }

      const report: FiltersReport = {
        checkedAt: now.toISOString(),
        projectId,
        sourceRunId: graph?.runId ?? null,
        periodDays,
        entries,
        todoCreated,
        pages: {
          total: crawlPages.length,
          audited: text.pages.length,
          skippedForeignLang: foreignLang,
          skippedNoEvidence: text.skippedNoEvidence,
          skippedNonHtml: text.skippedNonHtml,
          skippedUnreadable: text.skippedUnreadable,
          truncated: Math.max(0, text.eligible - maxTextPages),
        },
        notes,
        limits: { maxTextPages, dedupDays: FILTERS_LIMITS.dedupDays },
      };

      await store.updateRunManifest(ctx.job.runId, { filters: report });

      ctx.log.info("filters finished", {
        projectId,
        periodDays,
        entries: entries.length,
        written: records.length,
        deduped: dedupedCount,
        todo: todoCreated,
        sourceRunId: report.sourceRunId,
        verdict: entries[0]?.verdict ?? null,
      });

      return { completeness: 1 };
    },
  };
}
