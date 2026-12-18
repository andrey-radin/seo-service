import {
  analyzeText,
  compareWithCorpus,
  evaluateTextFlags,
  extractPageFacts,
  lemmaFrequencies,
  textLemmas,
  type LemmaFrequency,
  type TextFlags,
  type TextMetrics,
  type TextThresholds,
} from "@seo/core";
import { JobError, RU_STOPWORDS } from "@seo/shared";
import type { fetchPage } from "@seo/crawler";
import { openPageLoader, type RenderTransportFactory, type ResolveHost } from "../browser/render-loader";
import { mapWithConcurrency } from "./concurrency";
import { analyzeZoneRelevance, type ZoneTexts } from "./zone-relevance";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T1-08 «Текстовые анализаторы»: тошнота, водность, частотность лемм, объём,
 * облако тегов, внутренняя уникальность.
 *
 * Все формулы — `@seo/core/text` (§17.11), здесь только сбор исходника и отчёт.
 * Внутренняя уникальность считается по шинглам самого текста; сравнение
 * «со своим корпусом» — только по реальным страницам краула в этом run,
 * без выдуманного индекса. Пороги — из `scoring_config.thresholds`.
 */

export const TEXT_ANALYZER_LIMITS = {
  /** Сколько лемм отдавать в облако. */
  cloudSize: 50,
  /** Сколько документов корпуса реально скачивать за один прогон. */
  maxCorpusDocs: 20,
  /** Символов одного документа корпуса, которые идут в сравнение. */
  maxCorpusDocChars: 200_000,
  /** Сколько символов исходника хранить в отчёте для проверки. */
  sampleChars: 500,
} as const;

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENCY = 3;

/** Значения по умолчанию совпадают с сидом `scoring_config` (§17.11). */
export const DEFAULT_TEXT_THRESHOLDS: TextThresholds = {
  waterMax: 65,
  nauseaMax: 8,
  academicNauseaMax: 3,
  spamMax: 60,
  minInternalUniqueness: 0.7,
};

export interface TextCorpusReport {
  /** Источник корпуса: только реальные страницы краула этого run. */
  source: "crawl_pages";
  documents: number;
  shingleSize: number;
  jaccardVsCorpus: number;
  maxJaccardVsDocument: number;
  closestDocumentIndex: number;
  closestUrl: string | null;
  note: string | null;
}

export interface TextAnalyzerReport {
  checkedAt: string;
  mode: "url" | "text";
  source: {
    url: string;
    finalUrl: string | null;
    status: number | null;
    contentType: string | null;
  } | null;
  shingleSize: number;
  dropStopwords: boolean;
  metrics: TextMetrics;
  /** Облако лемм (без стоп-слов, если `dropStopwords`). */
  cloud: LemmaFrequency[];
  flags: TextFlags;
  thresholds: TextThresholds;
  corpus: TextCorpusReport | null;
  /** Начало исходника — чтобы отчёт было чем проверить. */
  sample: string;
  notes: string[];
}

export interface TextAnalyzerInput {
  url: string | null;
  text: string | null;
  shingleSize: number;
  compareWithCrawl: boolean;
  dropStopwords: boolean;
  thresholds: TextThresholds;
}

export interface TextAnalyzerDeps {
  loader: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  /** URL-ы уже скроушенных страниц этого run (для сравнения с корпусом). */
  corpusUrls?: readonly string[];
  maxCorpusDocs?: number;
}

export function thresholdsFromConfig(
  config: Readonly<Record<string, number>> | null | undefined,
): TextThresholds {
  const pick = (key: keyof TextThresholds): number => {
    const value = config?.[key];
    return typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_TEXT_THRESHOLDS[key];
  };
  return {
    waterMax: pick("waterMax"),
    nauseaMax: pick("nauseaMax"),
    academicNauseaMax: pick("academicNauseaMax"),
    spamMax: pick("spamMax"),
    minInternalUniqueness: pick("minInternalUniqueness"),
  };
}

/** Облако лемм: те же леммы, что в метриках, но стоп-слова можно отбросить. */
export function buildCloud(
  text: string,
  options: { dropStopwords: boolean; limit?: number } = { dropStopwords: false },
): LemmaFrequency[] {
  const tokens = textLemmas(text);
  const filtered = options.dropStopwords ? tokens.filter((lemma) => !RU_STOPWORDS.has(lemma)) : tokens;
  return lemmaFrequencies(filtered).slice(0, options.limit ?? TEXT_ANALYZER_LIMITS.cloudSize);
}

function isHtml(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

async function loadText(
  input: TextAnalyzerInput,
  deps: TextAnalyzerDeps,
): Promise<{ text: string; source: TextAnalyzerReport["source"] }> {
  if (input.text !== null) {
    return { text: input.text, source: null };
  }
  if (!input.url) {
    throw new JobError("validation", "text_analysis: нужен url или text");
  }

  const page = await deps.loader(input.url, {
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: deps.maxBytes ?? MAX_BYTES,
  });
  if (!isHtml(page.contentType)) {
    throw new JobError(
      "validation",
      `text_analysis: ${page.finalUrl || input.url} — не HTML (${page.contentType ?? "unknown"})`,
    );
  }
  const facts = extractPageFacts(page.body, page.finalUrl || input.url, {
    ttfbMs: page.ttfbMs,
    contentType: page.contentType,
  });
  return {
    text: facts.text,
    source: {
      url: input.url,
      finalUrl: page.finalUrl || input.url,
      status: page.status,
      contentType: page.contentType,
    },
  };
}

function corpusReport(
  text: string,
  docs: readonly { url: string; text: string }[],
  shingleSize: number,
  analyzedUrl: string | null,
): TextCorpusReport {
  const available = docs.filter((doc) => doc.url !== analyzedUrl);
  if (available.length === 0) {
    return {
      source: "crawl_pages",
      documents: 0,
      shingleSize,
      jaccardVsCorpus: 0,
      maxJaccardVsDocument: 0,
      closestDocumentIndex: -1,
      closestUrl: null,
      note: "в крауле этого run нет других страниц — сравнение с корпусом не выполнено",
    };
  }

  const comparison = compareWithCorpus(
    textLemmas(text),
    available.map((doc) => textLemmas(doc.text.slice(0, TEXT_ANALYZER_LIMITS.maxCorpusDocChars))),
    shingleSize,
  );
  const closest = comparison.closestDocumentIndex >= 0 ? available[comparison.closestDocumentIndex] : undefined;
  return {
    source: "crawl_pages",
    documents: available.length,
    shingleSize,
    jaccardVsCorpus: comparison.jaccardVsCorpus,
    maxJaccardVsDocument: comparison.maxJaccardVsDocument,
    closestDocumentIndex: comparison.closestDocumentIndex,
    closestUrl: closest?.url ?? null,
    note: null,
  };
}

export async function analyzeTextSource(
  input: TextAnalyzerInput,
  deps: TextAnalyzerDeps,
): Promise<TextAnalyzerReport> {
  const loaded = await loadText(input, deps);
  const text = loaded.text;
  const notes: string[] = [];

  const metrics = analyzeText(text, { shingleSize: input.shingleSize });
  const flags = evaluateTextFlags(metrics, input.thresholds);

  if (metrics.words === 0) {
    notes.push("в тексте нет токенов — метрики пустые, проверьте исходник");
  }
  if (input.compareWithCrawl && loaded.source === null) {
    notes.push("compareWithCrawl игнорируется для прямого текста: у него нет страницы в этом run");
  }

  let corpus: TextCorpusReport | null = null;
  if (input.compareWithCrawl && loaded.source !== null) {
    const urls = (deps.corpusUrls ?? []).slice(0, deps.maxCorpusDocs ?? TEXT_ANALYZER_LIMITS.maxCorpusDocs);
    const docs = await mapWithConcurrency(urls, MAX_CONCURRENCY, async (url) => {
      try {
        const page = await deps.loader(url, {
          timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBytes: deps.maxBytes ?? MAX_BYTES,
        });
        if (!isHtml(page.contentType)) return null;
        // Страницы с ошибкой в корпус не идут: сравнивать текст 500-й не с чем.
        if (page.status >= 400) return null;
        return { url, text: extractPageFacts(page.body, page.finalUrl || url).text };
      } catch {
        return null;
      }
    });
    const loadedDocs = docs.filter((doc): doc is { url: string; text: string } => doc !== null);
    if (loadedDocs.length < urls.length) {
      notes.push(`корпус: загружено ${loadedDocs.length} из ${urls.length} страниц (остальные недоступны)`);
    }
    corpus = corpusReport(text, loadedDocs, input.shingleSize, loaded.source.finalUrl ?? loaded.source.url);
  }

  return {
    checkedAt: new Date().toISOString(),
    mode: loaded.source ? "url" : "text",
    source: loaded.source,
    shingleSize: input.shingleSize,
    dropStopwords: input.dropStopwords,
    metrics,
    cloud: buildCloud(text, { dropStopwords: input.dropStopwords }),
    flags,
    thresholds: input.thresholds,
    corpus,
    sample: text.slice(0, TEXT_ANALYZER_LIMITS.sampleChars),
    notes,
  };
}

export interface TextAnalyzerHandlerOptions {
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  /** Сколько страниц краула брать в корпус (по умолчанию 20). */
  maxCorpusDocs?: number;
  /** Фабрика рендер-транспорта для browser-lane (инъекция в тестах). */
  renderTransportFactory?: RenderTransportFactory;
  resolveHost?: ResolveHost;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Факты страницы → зоны для F-T1-09 (title/description/h1/h2/body). */
export function pageZones(facts: {
  title: string | null;
  description: string | null;
  h1: readonly string[];
  h2: readonly string[];
  text: string;
}): ZoneTexts {
  return {
    title: facts.title ?? "",
    description: facts.description ?? "",
    h1: facts.h1.join(" "),
    h2: facts.h2.join(" "),
    body: facts.text,
  };
}

async function handleZoneRelevance(
  payload: Record<string, unknown>,
  ctx: JobContext,
  store: DomainStore,
  options: TextAnalyzerHandlerOptions,
  loader: typeof fetchPage,
): Promise<HandlerResult> {
  const url = payloadString(payload, "url");
  if (!url) {
    throw new JobError("validation", "zone_relevance: нужен payload.url");
  }

  const rawQueries = payload.queries;
  const queries = Array.isArray(rawQueries)
    ? rawQueries.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    : [];
  if (queries.length === 0) {
    throw new JobError("validation", "zone_relevance: нужен непустой payload.queries");
  }

  const page = await loader(url, {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: MAX_BYTES,
  });
  if (!isHtml(page.contentType)) {
    throw new JobError(
      "validation",
      `zone_relevance: ${page.finalUrl || url} — не HTML (${page.contentType ?? "unknown"})`,
    );
  }

  const facts = extractPageFacts(page.body, page.finalUrl || url, {
    ttfbMs: page.ttfbMs,
    contentType: page.contentType,
  });

  const scoring = await store.getActiveScoringConfig();
  const report = analyzeZoneRelevance({
    source: {
      url,
      finalUrl: page.finalUrl || url,
      status: page.status,
      contentType: page.contentType,
    },
    zones: pageZones(facts),
    queries,
    thresholds: thresholdsFromConfig(scoring?.thresholds),
    ...(typeof scoring?.thresholds?.zoneDensityMax === "number"
      ? { zoneDensityMax: scoring.thresholds.zoneDensityMax }
      : {}),
    useSerpMedian: payload.useSerpMedian === true,
  });

  await store.updateRunManifest(ctx.job.runId, { zoneRelevance: report });

  ctx.log.info("zone relevance finished", {
    queries: report.queries.length,
    densityHigh: report.queries.filter((query) => query.densityHigh).length,
    titleRepeats: report.queries.filter((query) => query.titleRepeats.length > 0).length,
  });

  return { completeness: 1 };
}

/**
 * Обработчик kind `text_analysis` (F-T1-08). Результат — `manifest.textAnalysis`:
 * отдельной таблицы под него §5.2 не предусматривает.
 */
export function createTextAnalyzerHandler(
  store: DomainStore,
  options: TextAnalyzerHandlerOptions = {},
): JobHandler {
  return {
    id: "text_analysis",
    kinds: ["text_analysis"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      const pageLoader = await openPageLoader({
        kind: "text_analysis",
        lane: ctx.job.lane,
        renderJs: payload.renderJs,
        ...(options.fetchPageImpl ? { fetchPageImpl: options.fetchPageImpl } : {}),
        ...(options.renderTransportFactory
          ? { renderTransportFactory: options.renderTransportFactory }
          : {}),
        ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
      });
      try {
        if (payload.mode === "zone_relevance") {
          return await handleZoneRelevance(payload, ctx, store, options, pageLoader.loader);
        }

        const url = payloadString(payload, "url");
        const text = payloadString(payload, "text");
        if ((url === null) === (text === null)) {
          throw new JobError("validation", "text_analysis: нужен ровно один из url|text");
        }

        const compareWithCrawl = payload.compareWithCrawl === true;
        const corpusUrls: string[] = [];
        if (compareWithCrawl && url !== null) {
          const pages = await store.listCrawlPages(ctx.job.runId, 500);
          for (const page of pages) {
            if (page.url !== url) corpusUrls.push(page.url);
          }
        }

        const scoring = await store.getActiveScoringConfig();
        const report = await analyzeTextSource(
          {
            url,
            text,
            shingleSize:
              typeof payload.shingleSize === "number" && payload.shingleSize >= 3 && payload.shingleSize <= 5
                ? payload.shingleSize
                : 3,
            compareWithCrawl,
            dropStopwords: payload.dropStopwords === true,
            thresholds: thresholdsFromConfig(scoring?.thresholds),
          },
          {
            loader: pageLoader.loader,
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(options.maxCorpusDocs !== undefined ? { maxCorpusDocs: options.maxCorpusDocs } : {}),
            corpusUrls,
          },
        );

        await store.updateRunManifest(ctx.job.runId, { textAnalysis: report });

        ctx.log.info("text analysis finished", {
          mode: report.mode,
          words: report.metrics.words,
          wateriness: report.metrics.wateriness,
          classicNausea: report.metrics.classicNausea,
          internalUniqueness: report.metrics.internalUniqueness,
          corpusDocuments: report.corpus?.documents ?? 0,
        });

        return { completeness: 1 };
      } finally {
        await pageLoader.close();
      }
    },
  };
}
