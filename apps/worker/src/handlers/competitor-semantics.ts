import { JobError, normalizeHostname } from "@seo/shared";
import { crawlSite, CrawlAbortedError, type CrawlScopeSpec } from "@seo/crawler";
import { anchorsOf, extractNgramCandidates, type NgramDocument } from "@seo/core";
import type { WordstatFrequencyRow } from "@seo/db";
import { bestFrequencies } from "./cluster-by-top";
import { isHtmlPage, pageFacts, type CrawlHandlerOptions } from "./crawl";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-10 «Семантика конкурента и связанные запросы» (§17.8).
 *
 * Краул сайта конкурента (≤500 страниц) → n-граммы title/H1/анкоров →
 * кандидаты фраз → частоты Wordstat (только из глобального кэша) → опционально
 * сохранение набора фраз.
 *
 * Честность:
 *  - страницы конкурента НЕ пишутся в `crawl_pages` — это не наш краул;
 *  - Wordstat не запрашивается: платного/облачного доступа нет, поэтому частоты
 *    берутся из уже собранного кэша, а их отсутствие помечается, а не нулём;
 *  - связанные запросы: провайдера подсказок/related в системе нет, поэтому
 *    блок отдаётся как `unavailable`, а не выдумывается.
 */

export const COMPETITOR_SEMANTICS_LIMITS = {
  minPages: 50,
  maxPages: 500,
  defaultPages: 300,
  minPageFrequency: 2,
  maxCandidates: 500,
} as const;

export interface CompetitorSemanticsCandidate {
  phrase: string;
  lemmaKey: string;
  size: number;
  pageCount: number;
  occurrences: number;
  sources: { title: number; h1: number; anchor: number };
  /** Частота Wordstat из кэша; null — данных нет. */
  frequency: number | null;
}

export interface RelatedQueriesBlock {
  status: "unavailable";
  queries: string[];
  reason: string;
}

export interface CompetitorSemanticsReport {
  checkedAt: string;
  projectId: string;
  competitorDomain: string;
  startUrl: string;
  region: string;
  limit: number;
  pagesFetched: number;
  htmlPages: number;
  limitReached: boolean;
  errors: number;
  blockedByRobots: number;
  candidates: CompetitorSemanticsCandidate[];
  /** Кандидатов отброшено фильтром (минус-слова + порог страниц). */
  filteredOut: number;
  related: RelatedQueriesBlock;
  savedSetId: string | null;
  notes: string[];
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadLimit(payload: Record<string, unknown>): number {
  const raw = payload.limit;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return COMPETITOR_SEMANTICS_LIMITS.defaultPages;
  return Math.min(
    COMPETITOR_SEMANTICS_LIMITS.maxPages,
    Math.max(COMPETITOR_SEMANTICS_LIMITS.minPages, Math.floor(value)),
  );
}

function minusWordsOf(payload: Record<string, unknown>): string[] {
  const raw = payload.minusWords;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** Домен конкурента → стартовый URL; схема и путь из входа отбрасываются. */
export function competitorStartUrl(raw: string): string {
  const trimmed = raw.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new JobError("validation", `competitor_semantics: некорректный домен «${raw}»`);
  }
  const host = normalizeHostname(parsed.hostname);
  if (host.length === 0 || !host.includes(".")) {
    throw new JobError("validation", `competitor_semantics: некорректный домен «${raw}»`);
  }
  return `https://${host}/`;
}

export function createCompetitorSemanticsHandler(
  store: DomainStore,
  options: CrawlHandlerOptions = {},
): JobHandler {
  return {
    id: "competitor-semantics",
    kinds: ["competitor_semantics"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log, env } = ctx;

      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "competitor_semantics: рендер JS (browser lane) не реализован — запустите без renderJs",
        );
      }

      const projectId = payloadString(job.payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", "competitor_semantics: payload.projectId обязателен");
      }
      const domainInput = payloadString(job.payload, "competitorDomain");
      if (!domainInput) {
        throw new JobError(
          "validation",
          "competitor_semantics: payload.competitorDomain обязателен",
        );
      }
      const region = payloadString(job.payload, "region");
      if (!region) {
        throw new JobError("validation", "competitor_semantics: payload.region обязателен");
      }

      const startUrl = competitorStartUrl(domainInput);
      const limit = payloadLimit(job.payload);
      const minusWords = minusWordsOf(job.payload);
      const saveAsSet = job.payload.saveAsSet === true;

      const scope: CrawlScopeSpec = { kind: "domain", startUrl };
      const documents: NgramDocument[] = [];
      let htmlPages = 0;
      let firstError: unknown = null;

      let summary;
      try {
        summary = await crawlSite(scope, {
          limit,
          maxDepth: env.CRAWL_MAX_DEPTH,
          userAgent: env.CRAWL_USER_AGENT,
          timeoutMs: env.CRAWL_TIMEOUT_MS,
          maxBytes: env.CRAWL_MAX_BYTES,
          signal: ctx.signal,
          transport: options.transport,
          resolveHost: options.resolveHost,
          internalAllowlist: options.internalAllowlist,
          onError: (_url, error) => {
            firstError ??= error;
          },
          onPage: async (page) => {
            if (ctx.signal.aborted) throw new CrawlAbortedError(page.url);
            if (!isHtmlPage(page)) return;
            htmlPages += 1;
            const facts = pageFacts(page);
            documents.push({
              url: facts.finalUrl || page.url,
              title: facts.title,
              h1: facts.h1,
              anchors: anchorsOf(facts.links, facts.finalUrl || page.url),
            });
          },
        });
      } catch (error) {
        if (error instanceof CrawlAbortedError || ctx.signal.aborted) {
          throw new JobError("cancelled", `competitor_semantics aborted for ${startUrl}`);
        }
        throw error;
      }

      if (summary.pages.length === 0) {
        if (summary.blockedByRobots.length > 0) {
          throw new JobError("no_rights", `robots.txt запрещает обход ${startUrl}`);
        }
        const message =
          firstError instanceof Error
            ? firstError.message
            : (summary.errors[0]?.message ?? "no pages fetched");
        throw new JobError("source_unavailable", `competitor_semantics: ${message}`);
      }

      if (documents.length === 0) {
        throw new JobError(
          "source_unavailable",
          `competitor_semantics: ни одной HTML-страницы на ${startUrl} — кандидатов нет`,
        );
      }

      // Отбрасывание честно считается отдельным проходом: столько n-грамм не
      // прошло порог страниц или минус-слова (это не «пустой» результат краула).
      const unfiltered = extractNgramCandidates(documents, {
        sizes: [2, 3],
        minPages: 1,
      });
      const filtered = extractNgramCandidates(documents, {
        sizes: [2, 3],
        minPages: COMPETITOR_SEMANTICS_LIMITS.minPageFrequency,
        minusWords,
      });
      const candidates = filtered.slice(0, COMPETITOR_SEMANTICS_LIMITS.maxCandidates);

      const frequencyRows: WordstatFrequencyRow[] = await store.listWordstatFrequencies({
        phrases: candidates.map((candidate) => candidate.phrase),
        region,
      });
      const frequencyByPhrase = bestFrequencies(frequencyRows);

      const rows: CompetitorSemanticsCandidate[] = candidates.map((candidate) => ({
        ...candidate,
        frequency: frequencyByPhrase.get(candidate.phrase.trim().toLowerCase()) ?? null,
      }));

      const checkedAt = new Date();
      let savedSetId: string | null = null;
      if (saveAsSet && rows.length > 0) {
        const saved = await store.saveKeywordSet({
          projectId,
          name: `Семантика конкурента ${new URL(startUrl).hostname}`,
          source: "competitor",
          keywords: rows.map((row) => ({ phrase: row.phrase, lemmaKey: row.lemmaKey })),
        });
        savedSetId = saved.setId;
      }

      const notes: string[] = [
        `краул ${startUrl}: ${summary.pages.length} страниц, лимит ${limit}`,
        `кандидаты — n-граммы (2–3 слова) из title/H1/анкоров, минимум ${COMPETITOR_SEMANTICS_LIMITS.minPageFrequency} страницы`,
        "частоты — только из глобального кэша Wordstat; новый сбор не выполняется",
      ];
      if (minusWords.length > 0) {
        notes.push(`минус-слова: ${minusWords.join(", ")}`);
      }
      if (summary.limitReached) {
        notes.push(
          `достигнут лимит страниц (${limit}): кандидаты неполные, увеличьте limit или сузьте scope`,
        );
      }
      if (summary.errors.length > 0) {
        notes.push(`ошибок загрузки: ${summary.errors.length}`);
      }
      if (summary.blockedByRobots.length > 0) {
        notes.push(`robots.txt запретил страниц: ${summary.blockedByRobots.length}`);
      }
      if (frequencyByPhrase.size === 0) {
        notes.push("частот Wordstat нет: поле frequency = null");
      }
      if (filtered.length > candidates.length) {
        notes.push(
          `кандидатов больше лимита ${COMPETITOR_SEMANTICS_LIMITS.maxCandidates}: в отчёт попали первые ${candidates.length}`,
        );
      }
      notes.push(
        "связанные запросы недоступны: провайдера подсказок/related в системе нет",
      );

      const report: CompetitorSemanticsReport = {
        checkedAt: checkedAt.toISOString(),
        projectId,
        competitorDomain: new URL(startUrl).hostname,
        startUrl,
        region,
        limit,
        pagesFetched: summary.pages.length,
        htmlPages,
        limitReached: summary.limitReached,
        errors: summary.errors.length,
        blockedByRobots: summary.blockedByRobots.length,
        candidates: rows,
        filteredOut: Math.max(0, unfiltered.length - filtered.length),
        related: {
          status: "unavailable",
          queries: [],
          reason:
            "провайдер связанных запросов/подсказок не подключён (нет доступа к API) — данные не выдумываются",
        },
        savedSetId,
        notes,
      };
      await store.updateRunManifest(job.runId, { competitorSemantics: report });

      log.info("competitor semantics finished", {
        domain: report.competitorDomain,
        pages: summary.pages.length,
        candidates: rows.length,
        savedSetId,
      });

      return {
        completeness:
          summary.pages.length === 0
            ? 0
            : summary.pages.length / (summary.pages.length + summary.errors.length),
      };
    },
  };
}
