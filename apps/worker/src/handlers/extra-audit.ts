import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  EXTRA_CATEGORIES,
  EXTRA_CATEGORY_LIMITS,
  extractExtraFacts,
  extractPageFacts,
  extraRulesFor,
  type ExtraCategory,
  type HreflangEntry,
  type PageFacts,
  type RuleFinding,
} from "@seo/core";
import { JobError } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import { toFindingRecords } from "./crawl";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-16 «Доп. аудит-категории»: a11y, perf и hreflang по HTML прогона краула.
 *
 * Источник — evidence конкретного run-а (§7.2), а не повторные запросы: аудит
 * обязан смотреть ровно тот HTML, который видел краул. Если evidence для
 * страницы нет, она честно попадает в `skippedNoEvidence`, а не проверяется
 * «примерно».
 *
 * Что не проверяется и почему — в `EXTRA_CATEGORY_LIMITS`: контраст (WCAG 1.4.3)
 * требует рендера и вычисленных стилей, полевые метрики — PSI/CrUX. Выдавать их
 * за проверенные нельзя (§28).
 */

export const EXTRA_AUDIT_LIMITS = {
  /** Сколько страниц прогона разбирать за один запуск. */
  maxPages: 2_000,
  concurrency: 8,
} as const;

/** Оценка в `scores` есть только для этих категорий (схема §5.2). */
type ScoredCategory = "a11y" | "perf";

function isScored(category: ExtraCategory): category is ScoredCategory {
  return category === "a11y" || category === "perf";
}

/** Нормализация URL для сопоставления hreflang-целей: без hash, lowercase host, без хвостового '/'. */
function normalizeAuditUrl(value: string): string | null {
  try {
    const url = new URL(value);
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${path}${url.search}`;
  } catch {
    return null;
  }
}

function resolveAuditUrl(href: string, base: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

interface HreflangPageFacts {
  url: string;
  finalUrl: string;
  hreflang: HreflangEntry[];
}

export interface ExtraAuditOptions {
  /** Корень CAS; по умолчанию `env.EVIDENCE_DIR`. */
  evidenceDir?: string;
  /** Чтение HTML по sha256 evidence-объекта (в тестах подменяется). */
  readEvidenceHtml?: (ref: string) => Promise<string | null>;
  maxPages?: number;
  now?: () => Date;
}

export interface ExtraAuditCategoryReport {
  category: ExtraCategory;
  ruleIds: string[];
  /** Сколько страниц затронуто хотя бы одним правилом категории. */
  affectedPages: number;
  findings: number;
  /** Скор по формуле §17.17; null там, где схема §5.2 не даёт kind. */
  score: number | null;
  scoreId: string | null;
}

export interface ExtraAuditReport {
  checkedAt: string;
  /** Прогон, чьи crawl_pages разбирались. */
  sourceRunId: string;
  categories: ExtraCategory[];
  pages: {
    total: number;
    audited: number;
    skippedNoEvidence: number;
    /** Ответ 4xx/5xx — аудит к нему неприменим. */
    skippedNonHtml: number;
    /** PDF/картинки и прочее не-HTML по `content-type`. */
    skippedForeignContent: number;
    /** evidence есть, но файл не читается (повреждён/удалён CAS). */
    skippedUnreadable: number;
  };
  findings: Record<ExtraCategory, number>;
  scores: Partial<Record<ExtraCategory, number>>;
  rules: Array<{ id: string; category: ExtraCategory; severity: string }>;
  reports: ExtraAuditCategoryReport[];
  notes: string[];
}

function parseCategories(raw: unknown): ExtraCategory[] {
  const allowed = new Set<string>(EXTRA_CATEGORIES);
  if (!Array.isArray(raw)) return [...EXTRA_CATEGORIES];
  const picked = raw.filter((value): value is string => typeof value === "string" && allowed.has(value));
  const unique = [...new Set(picked)] as ExtraCategory[];
  return unique.length > 0 ? unique : [...EXTRA_CATEGORIES];
}

function isAuditable(status: number | null): boolean {
  if (status === null) return true;
  return status >= 200 && status < 400;
}

/** Значение из `crawl_pages.meta` как число (jsonb не гарантирует тип). */
function metaNumber(meta: Record<string, unknown>, key: string): number | null {
  const value = meta[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function metaString(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Evidence-бандл: `<root>/ab/<sha>.json.gz` с полем `html`. */
export function createEvidenceHtmlReader(root: string): (ref: string) => Promise<string | null> {
  const base = resolve(root);
  return async (ref: string) => {
    if (!/^[a-f0-9]{64}$/i.test(ref)) return null;
    const path = resolve(base, ref.slice(0, 2), `${ref}.json.gz`);
    try {
      const raw = gunzipSync(readFileSync(path)).toString("utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const html = (parsed as { html?: unknown }).html;
      return typeof html === "string" && html.length > 0 ? html : null;
    } catch {
      return null;
    }
  };
}

async function degradeOptionalSource(
  ctx: JobContext,
  store: DomainStore,
  error: JobError,
): Promise<HandlerResult | null> {
  if (ctx.job.payload.optional !== true) return null;
  await store.updateRunManifest(ctx.job.runId, {
    extraAudit: {
      status: "unavailable",
      checkedAt: new Date().toISOString(),
      error: error.message,
    },
  });
  ctx.log.warn("extra audit optional source unavailable", { error: error.message });
  return { completeness: 0 };
}

export function createExtraAuditHandler(
  store: DomainStore,
  options: ExtraAuditOptions = {},
): JobHandler {
  return {
    id: "extra_audit",
    kinds: ["extra_audit"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "extra_audit: статический аудит не требует браузера — service-lane",
        );
      }

      const payload = ctx.job.payload;
      const rawRunId = payload.runId;
      const sourceRunId =
        typeof rawRunId === "string" && rawRunId.length > 0 ? rawRunId : ctx.job.runId;
      const categories = parseCategories(payload.categories);
      const entries = extraRulesFor(categories);
      const ruleIds = entries.map((entry) => entry.rule.id);
      const maxPages = options.maxPages ?? EXTRA_AUDIT_LIMITS.maxPages;

      const readHtml =
        options.readEvidenceHtml ??
        createEvidenceHtmlReader(options.evidenceDir ?? ctx.env.EVIDENCE_DIR);

      const pages = await store.listCrawlPages(sourceRunId, maxPages);
      if (pages.length === 0) {
        const error = new JobError(
          "dependency_failed",
          `extra_audit: у прогона ${sourceRunId} нет crawl_pages — сначала нужен краул`,
        );
        const degraded = await degradeOptionalSource(ctx, store, error);
        if (degraded) return degraded;
        throw error;
      }

      const scoring = await store.getActiveScoringConfig();
      const thresholds: Readonly<Record<string, number>> = scoring?.thresholds ?? {};
      const scoringVersion = scoring?.version ?? "1.0.0";

      const auditable = pages.filter((page) => isAuditable(page.status) && page.evidenceRef !== null);
      const skippedNonHtml = pages.filter((page) => !isAuditable(page.status)).length;
      const skippedNoEvidence = pages.length - skippedNonHtml - auditable.length;

      let htmlPages = 0;
      let skippedUnreadable = 0;
      let skippedForeignContent = 0;
      const evidenceByUrl = new Map<string, string>();
      const findings: RuleFinding[] = [];
      const hreflangPages: HreflangPageFacts[] = [];

      await mapWithConcurrency(
        auditable,
        EXTRA_AUDIT_LIMITS.concurrency,
        async (page) => {
          if (ctx.signal.aborted) throw new JobError("cancelled", "extra_audit aborted");
          const ref = page.evidenceRef;
          if (ref === null) return;

          const meta = page.meta ?? {};
          const contentType = metaString(meta, "contentType");
          // PDF/картинки из краула — не HTML: правило a11y к ним неприменимо.
          if (contentType !== null && !/html|xhtml/i.test(contentType)) {
            skippedForeignContent += 1;
            return;
          }

          const html = await readHtml(ref);
          if (html === null) {
            skippedUnreadable += 1;
            return;
          }

          const ttfbMs = metaNumber(meta, "ttfbMs");
          const facts: PageFacts = extractPageFacts(html, page.url, {
            ...(ttfbMs === null ? {} : { ttfbMs }),
            ...(contentType === null ? {} : { contentType }),
          });
          facts.finalUrl = page.finalUrl ?? page.url;
          facts.status = page.status ?? 200;
          facts.htmlBytes = metaNumber(meta, "bytes") ?? facts.htmlBytes;
          facts.extra = extractExtraFacts(html);

          htmlPages += 1;
          evidenceByUrl.set(page.url, ref);
          if (page.finalUrl) evidenceByUrl.set(page.finalUrl, ref);
          hreflangPages.push({
            url: facts.url,
            finalUrl: facts.finalUrl,
            hreflang: facts.hreflang,
          });

          const ruleContext = { crawlablePages: 1, thresholds };
          for (const entry of entries) {
            findings.push(...entry.rule.evaluate(facts, ruleContext));
          }
        },
      );

      // hreflang_reciprocal_missing — межстраничная проверка: для каждой
      // hreflang-цели внутри прогона ищем обратную ссылку. Цели вне краула
      // не проверяем (честное ограничение, записано в EXTRA_CATEGORY_LIMITS).
      if (categories.includes("hreflang")) {
        const reciprocalRule = entries.find(
          (entry) => entry.rule.id === "hreflang_reciprocal_missing",
        )?.rule;
        if (reciprocalRule) {
          const byUrl = new Map<string, HreflangPageFacts>();
          for (const item of hreflangPages) {
            const keys = [item.url, item.finalUrl]
              .map((value) => normalizeAuditUrl(value))
              .filter((value): value is string => value !== null);
            for (const key of keys) byUrl.set(key, item);
          }
          const reported = new Set<string>();
          for (const item of hreflangPages) {
            const selfUrls = new Set(
              [item.url, item.finalUrl]
                .map((value) => normalizeAuditUrl(value))
                .filter((value): value is string => value !== null),
            );
            for (const link of item.hreflang) {
              if (link.lang.trim().toLowerCase() === "x-default") continue;
              const target = resolveAuditUrl(link.href, item.finalUrl || item.url);
              if (target === null) continue;
              const targetKey = normalizeAuditUrl(target);
              if (targetKey === null) continue;
              const targetPage = byUrl.get(targetKey);
              if (!targetPage) continue;
              const pointsBack = targetPage.hreflang.some((back) => {
                const backUrl = resolveAuditUrl(back.href, targetPage.finalUrl || targetPage.url);
                if (backUrl === null) return false;
                const normalized = normalizeAuditUrl(backUrl);
                return normalized !== null && selfUrls.has(normalized);
              });
              if (pointsBack) continue;
              const dedupeKey = `${item.url} ${targetKey}`;
              if (reported.has(dedupeKey)) continue;
              reported.add(dedupeKey);
              findings.push({
                ruleId: reciprocalRule.id,
                severity: reciprocalRule.severity,
                url: item.url,
                message: `hreflang ${link.lang} → ${target}: целевая страница не ссылается hreflang обратно`,
                data: { lang: link.lang, target },
              });
            }
          }
        }
      }

      if (htmlPages === 0) {
        const error = new JobError(
          "source_unavailable",
          `extra_audit: нет HTML в evidence для ${auditable.length} страниц прогона ${sourceRunId}`,
        );
        const degraded = await degradeOptionalSource(ctx, store, error);
        if (degraded) return degraded;
        throw error;
      }

      const persisted = await store.replaceFindings(
        ctx.job.runId,
        ruleIds,
        toFindingRecords(findings, evidenceByUrl),
      );

      // Скор категории — доля пройденных проверок «правило × страница»:
      // 100 × (1 − провалов / всего проверок). Формулу §17.17 здесь брать нельзя:
      // она нормирована на 10% покрытия и на a11y/perf, где проблемы есть почти
      // у каждой страницы, всегда даёт 0 — скор перестаёт что-либо различать.
      const findingsByCategory = new Map<ExtraCategory, RuleFinding[]>();
      const categoryByRule = new Map(entries.map((entry) => [entry.rule.id, entry.category]));
      for (const item of findings) {
        const category = categoryByRule.get(item.ruleId);
        if (!category) continue;
        const list = findingsByCategory.get(category) ?? [];
        list.push(item);
        findingsByCategory.set(category, list);
      }

      const reports: ExtraAuditCategoryReport[] = [];
      const scores: Partial<Record<ExtraCategory, number>> = {};
      // Форма отчёта стабильна: все категории схемы присутствуют, у
      // незапрошенных — 0 (в тестах и в UI к фигурируемому ключу не гадают).
      const findingsCount = Object.fromEntries(
        EXTRA_CATEGORIES.map((category) => [category, 0]),
      ) as Record<ExtraCategory, number>;

      for (const category of categories) {
        const categoryRules = entries
          .filter((entry) => entry.category === category)
          .map((entry) => entry.rule);
        const categoryFindings = findingsByCategory.get(category) ?? [];
        findingsCount[category] = categoryFindings.length;

        // Одна страница × одно правило = одна проверка; дубли по (rule,url) не считаем.
        const failedChecks = new Set(categoryFindings.map((item) => `${item.ruleId}\u0000${item.url}`)).size;
        const totalChecks = htmlPages * categoryRules.length;
        const scoreValue = totalChecks === 0 ? 0 : Math.round(100 * (1 - failedChecks / totalChecks));

        let scoreId: string | null = null;
        if (isScored(category)) {
          scoreId = await store.replaceScore(ctx.job.runId, {
            kind: category,
            scope: "site",
            value: scoreValue,
            breakdown: {
              formula: "passed_checks",
              auditedPages: htmlPages,
              rules: categoryRules.length,
              totalChecks,
              failedChecks,
              affectedPages: new Set(categoryFindings.map((item) => item.url)).size,
              findings: categoryFindings.length,
            },
            scoringVersion,
          });
          scores[category] = scoreValue;
        }

        reports.push({
          category,
          ruleIds: categoryRules.map((rule) => rule.id),
          affectedPages: new Set(categoryFindings.map((item) => item.url)).size,
          findings: categoryFindings.length,
          score: isScored(category) ? scoreValue : null,
          scoreId,
        });
      }

      const notes: string[] = [
        "аудит статический: считается по HTML из evidence прогона, без рендера JS",
      ];
      for (const category of categories) {
        for (const limit of EXTRA_CATEGORY_LIMITS[category]) notes.push(`${category}: ${limit}`);
      }
      if (categories.includes("hreflang")) {
        notes.push("hreflang: схема §5.2 не предусматривает kind=hreflang — скор не пишется");
      }
      if (skippedNoEvidence > 0) {
        notes.push(`evidence отсутствует у ${skippedNoEvidence} страниц — они не проверялись`);
      }
      if (skippedNonHtml > 0) {
        notes.push(`не-HTML ответы (4xx/5xx) пропущены: ${skippedNonHtml}`);
      }
      if (skippedForeignContent > 0) {
        notes.push(`не-HTML содержимое (PDF и т.п.) пропущено: ${skippedForeignContent}`);
      }
      if (skippedUnreadable > 0) {
        notes.push(`evidence не читается у ${skippedUnreadable} страниц — они не проверялись`);
      }
      if (pages.length >= maxPages) {
        notes.push(`разобрано ${maxPages} страниц — лимит прогона, остальные не проверялись`);
      }

      const report: ExtraAuditReport = {
        checkedAt: (options.now?.() ?? new Date()).toISOString(),
        sourceRunId,
        categories,
        pages: {
          total: pages.length,
          audited: htmlPages,
          skippedNoEvidence,
          skippedNonHtml,
          skippedForeignContent,
          skippedUnreadable,
        },
        findings: findingsCount,
        scores,
        rules: entries.map((entry) => ({
          id: entry.rule.id,
          category: entry.category,
          severity: entry.rule.severity,
        })),
        reports,
        notes,
      };

      await store.updateRunManifest(ctx.job.runId, { extraAudit: report });

      ctx.log.info("extra_audit finished", {
        sourceRunId,
        categories,
        audited: htmlPages,
        findings: persisted,
        scores,
      });

      return { completeness: pages.length === 0 ? 0 : htmlPages / pages.length };
    },
  };
}
