import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildCopywritingTerms,
  clusterHeadings,
  collectHighlights,
  extractPageFacts,
  recommendedVolume,
  type CopywritingDocument,
  type CopywritingHeadingCluster,
  type CopywritingHighlight,
  type CopywritingTerm,
  type CopywritingVolume,
} from "@seo/core";
import { fetchPage, type FetchResult } from "@seo/crawler";
import { buildDocx, type DocxBlock } from "@seo/reports";
import { JobError } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import {
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpStatus,
  type SerpTarget,
} from "./serp-core";
import { withSerpBrowser } from "./serp-browser";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-12 «ТЗ на SEO-копирайтинг» (§17.7).
 *
 * ТОП-10 по запросу → краул-lite страниц выдачи → корпус лемм:
 *  - термины: tf-idf, в ТЗ идут только те, что есть у ≥40% ТОП, с пометкой
 *    «недоиспользован» по нашей странице (если она передана);
 *  - объём: медиана слов ТОП ±20%;
 *  - структура: кластеры H2 по леммам, в ТЗ — кластеры у ≥30% ТОП;
 *  - подсветки: из сниппетов выдачи.
 *
 * LLM не вызывается: §17.7 упоминает его как опцию, но выдуманный текст в ТЗ
 * хуже детерминированных чисел. Всё, что не удалось собрать, помечается
 * (`null`/`unavailable` + `notes`), а не подменяется нулём.
 *
 * Файл — `.docx «SEO-center»` в `REPORTS_DIR/<runId>` и строка в `reports`
 * (`format=docx`), чтобы отчёт жил в общей модели, а не только на диске.
 */

export const COPYWRITING_LIMITS = {
  maxQueries: 10,
  topDepth: 10,
  /** Меньше трёх прочитанных страниц — медиана неустойчива, ставим пометку. */
  minTopPages: 3,
  concurrency: 4,
  timeoutMs: 15_000,
  maxBytes: 3 * 1024 * 1024,
  /** Сколько терминов/заголовков/подсветок попадает в docx. */
  docTerms: 30,
  docHeadings: 15,
  docHighlights: 15,
} as const;

export interface CopywritingSerpSummary {
  status: SerpStatus;
  provider: string;
  cached: boolean;
  top: number;
  checked: number;
  failed: number;
  error: string | null;
}

export interface CopywritingQueryBrief {
  query: string;
  serp: CopywritingSerpSummary;
  /** Прочитанные страницы ТОП (HTML, status < 400). */
  documents: number;
  volume: CopywritingVolume | null;
  headings: CopywritingHeadingCluster[];
  terms: CopywritingTerm[];
  highlights: CopywritingHighlight[];
  notes: string[];
}

export interface CopywritingBriefReport {
  generatedAt: string;
  projectId: string;
  region: string;
  device: string;
  engine: string;
  topDepth: number;
  ourUrl: string | null;
  queries: CopywritingQueryBrief[];
  document: { format: "docx"; path: string; bytes: number } | null;
  notes: string[];
}

export interface CopywritingHandlerOptions {
  serp?: SerpHandlerOptions;
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  concurrency?: number;
  now?: () => Date;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeDevice(raw: unknown): "desktop" | "mobile" | "tablet" {
  return raw === "mobile" || raw === "tablet" ? raw : "desktop";
}

function normalizeEngine(raw: unknown): "yandex" | "google" {
  return raw === "google" ? "google" : "yandex";
}

function isHtml(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

function parseQueries(payload: Record<string, unknown>): string[] {
  const raw = Array.isArray(payload.queries)
    ? payload.queries.filter((value): value is string => typeof value === "string")
    : [];
  const single = payloadString(payload, "query");
  const queries =
    raw.length > 0
      ? raw.map((value) => value.trim()).filter((value) => value.length > 0)
      : single
        ? [single]
        : [];
  if (queries.length === 0) {
    throw new JobError("validation", "copywriting_brief: нужен payload.queries или payload.query");
  }
  if (queries.length > COPYWRITING_LIMITS.maxQueries) {
    throw new JobError(
      "validation",
      `copywriting_brief: слишком много запросов (${queries.length} > ${COPYWRITING_LIMITS.maxQueries})`,
    );
  }
  return queries;
}

function parseOurUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw new JobError("validation", "copywriting_brief: payload.ourUrl должен быть строкой");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new JobError("validation", "copywriting_brief: payload.ourUrl некорректен");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new JobError("validation", "copywriting_brief: payload.ourUrl должен быть http(s)");
  }
  return raw;
}

interface LoadedTopPage {
  url: string;
  facts: ReturnType<typeof extractPageFacts>;
}

/** Читает страницу выдачи и снимает факты; null — страница непригодна. */
async function loadTopPage(
  loader: typeof fetchPage,
  url: string,
  timeoutMs: number,
  maxBytes: number,
): Promise<LoadedTopPage | null> {
  const loaded: FetchResult = await loader(url, { timeoutMs, maxBytes });
  if (loaded.status >= 400 || !isHtml(loaded.contentType)) return null;
  return {
    url,
    facts: extractPageFacts(loaded.body, loaded.finalUrl || url, {
      ttfbMs: loaded.ttfbMs,
      contentType: loaded.contentType,
    }),
  };
}

function toDocument(page: LoadedTopPage): CopywritingDocument {
  return {
    url: page.facts.finalUrl || page.url,
    text: page.facts.text,
    h2: page.facts.h2,
    wordCount: page.facts.wordCount,
  };
}

function volumeText(volume: CopywritingVolume | null): string {
  if (volume === null) {
    return "Объём не рассчитан: страницы ТОП не прочитаны.";
  }
  return (
    `Рекомендуемый объём: ${volume.min}–${volume.max} слов ` +
    `(медиана ТОП ${volume.median}, страниц ${volume.documents}, допуск ±${Math.round(volume.tolerance * 100)}%).`
  );
}

function termStatus(term: CopywritingTerm): string {
  if (term.underused === null) return "н/д (наша страница не передана)";
  return term.underused ? "недоиспользован" : "достаточно";
}

function briefBlocks(report: CopywritingBriefReport): DocxBlock[] {
  const blocks: DocxBlock[] = [
    { type: "heading", level: 1, text: "ТЗ на SEO-копирайтинг" },
    {
      type: "paragraph",
      runs: [
        { text: "Проект: ", bold: true },
        { text: report.ourUrl ?? report.projectId },
      ],
    },
    {
      type: "paragraph",
      text:
        `Регион: ${report.region} · Устройство: ${report.device} · ` +
        `Выдача: ${report.engine} · ТОП: ${report.topDepth} · ` +
        `Сформировано: ${report.generatedAt}`,
    },
  ];

  for (const query of report.queries) {
    blocks.push({ type: "heading", level: 2, text: `Запрос: «${query.query}»` });
    blocks.push({
      type: "paragraph",
      text:
        `Страниц ТОП прочитано: ${query.documents} (в выдаче ${query.serp.top}, ` +
        `ошибок ${query.serp.failed}).`,
    });

    blocks.push({ type: "heading", level: 3, text: "Объём" });
    blocks.push({ type: "paragraph", text: volumeText(query.volume) });

    blocks.push({ type: "heading", level: 3, text: "Структура H2" });
    if (query.headings.length === 0) {
      blocks.push({
        type: "paragraph",
        text: "Кластеры H2 не выделены: в ТОП нет повторяющихся заголовков.",
      });
    } else {
      for (const heading of query.headings.slice(0, COPYWRITING_LIMITS.docHeadings)) {
        blocks.push({
          type: "bullet",
          text:
            `${heading.heading} — у ${Math.round(heading.coverage * 100)}% ТОП ` +
            `(${heading.documents} стр.)`,
        });
      }
    }

    blocks.push({ type: "heading", level: 3, text: "Термины (LSI)" });
    if (query.terms.length === 0) {
      blocks.push({
        type: "paragraph",
        text: "Термины не выделены: нет лемм с покрытием ≥40% ТОП.",
      });
    } else {
      blocks.push({
        type: "table",
        header: ["Термин", "Покрытие ТОП", "Вхождений", "У нас /1000", "Статус"],
        rows: query.terms.slice(0, COPYWRITING_LIMITS.docTerms).map((term) => [
          term.surface,
          `${Math.round(term.coverage * 100)}%`,
          String(term.occurrences),
          term.ourShare === null ? "—" : String(term.ourShare),
          termStatus(term),
        ]),
      });
    }

    blocks.push({ type: "heading", level: 3, text: "Подсветки из выдачи" });
    if (query.highlights.length === 0) {
      blocks.push({ type: "paragraph", text: "Сниппеты выдачи не содержат подсветок." });
    } else {
      for (const highlight of query.highlights.slice(0, COPYWRITING_LIMITS.docHighlights)) {
        blocks.push({
          type: "bullet",
          text: `${highlight.text} (${highlight.documents} стр.)`,
        });
      }
    }

    if (query.notes.length > 0) {
      blocks.push({ type: "heading", level: 3, text: "Пометки" });
      for (const note of query.notes) {
        blocks.push({ type: "bullet", text: note });
      }
    }
  }

  if (report.notes.length > 0) {
    blocks.push({ type: "heading", level: 2, text: "Как считалось" });
    for (const note of report.notes) {
      blocks.push({ type: "bullet", text: note });
    }
  }

  return blocks;
}

/** Собирает docx-байты — отдельно от записи, чтобы тест проверял содержимое. */
export function buildCopywritingDocx(report: CopywritingBriefReport): Buffer {
  return buildDocx({ blocks: briefBlocks(report) });
}

export function createCopywritingHandler(
  store: DomainStore,
  options: CopywritingHandlerOptions = {},
): JobHandler {
  const loader = options.fetchPageImpl ?? fetchPage;

  return {
    id: "copywriting",
    kinds: ["tz_copywriting"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const payload = ctx.job.payload;
      const projectId = payloadString(payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", "copywriting_brief: payload.projectId обязателен");
      }
      const region = payloadString(payload, "region");
      if (!region) {
        throw new JobError("validation", "copywriting_brief: payload.region обязателен");
      }

      const queries = parseQueries(payload);
      const device = normalizeDevice(payload.device);
      const engine = normalizeEngine(payload.engine);
      const topDepth = Math.min(
        COPYWRITING_LIMITS.topDepth,
        Math.max(1, Number(payload.topDepth) || COPYWRITING_LIMITS.topDepth),
      );
      const ourUrl = parseOurUrl(payload.ourUrl);
      if (engine === "google" && ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "copywriting_brief: Google SERP доступен только в browser-lane (method=browser)",
        );
      }

      const timeoutMs = options.timeoutMs ?? COPYWRITING_LIMITS.timeoutMs;
      const maxBytes = options.maxBytes ?? COPYWRITING_LIMITS.maxBytes;
      const concurrency = options.concurrency ?? COPYWRITING_LIMITS.concurrency;
      const now = options.now?.() ?? new Date();
      const serpHandle = ctx.job.lane === "browser"
        ? await withSerpBrowser(ctx, { ...(options.serp ?? {}), method: "browser" })
        : null;
      const serpOptions: SerpHandlerOptions = serpHandle?.options ?? {
        ...(options.serp ?? {}),
        method: options.serp?.method ?? "cloud",
      };
      try {

      const notes: string[] = [
        "термины — tf-idf по леммам; в ТЗ идут только с покрытием ≥40% ТОП (§17.7)",
        "структура — кластеры H2 по леммам с покрытием ≥30% ТОП",
        "объём — медиана слов ТОП ±20%; подсветки — из сниппетов выдачи",
        "LLM не вызывается: все рекомендации детерминированные",
      ];

      // Наша страница опциональна: без неё «недоиспользован» не вычисляется.
      let ourText: string | null = null;
      let ourWordCount: number | null = null;
      if (ourUrl) {
        try {
          const ours = await loadTopPage(loader, ourUrl, timeoutMs, maxBytes);
          if (ours === null) {
            notes.push(`наша страница ${ourUrl} не HTML или вернула ошибку — underused = null`);
          } else {
            ourText = ours.facts.text;
            ourWordCount = ours.facts.wordCount;
          }
        } catch (error) {
          notes.push(
            `наша страница ${ourUrl} недоступна (${error instanceof Error ? error.message : String(error)}) — underused = null`,
          );
        }
      } else {
        notes.push("ourUrl не передан: колонка «У нас /1000» и underused остаются null");
      }

      const rows: CopywritingQueryBrief[] = [];
      let withDocuments = 0;

      for (const query of queries) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "copywriting_brief aborted between queries");
        }

        const queryNotes: string[] = [];
        const target: SerpTarget = {
          query,
          engine,
          region,
          device,
          depth: topDepth,
          domain: null,
          projectId,
        };
        const serp = await collectSerpTarget(ctx, store, target, serpOptions);
        const candidates = serp.organic.slice(0, topDepth);

        const loadedPages = await mapWithConcurrency(
          candidates,
          concurrency,
          async (entry): Promise<LoadedTopPage | null> => {
            try {
              return await loadTopPage(loader, entry.url, timeoutMs, maxBytes);
            } catch {
              return null;
            }
          },
        );
        const pages = loadedPages.filter((page): page is LoadedTopPage => page !== null);
        const documents = pages.map(toDocument);

        if (serp.status === "unavailable") {
          queryNotes.push(`выдача недоступна: ${serp.error ?? "нет данных"}`);
        } else if (candidates.length === 0) {
          queryNotes.push("в выдаче нет органических результатов");
        }
        if (candidates.length > 0 && documents.length === 0) {
          queryNotes.push("ни одна страница ТОП не прочитана — термины и объём не рассчитаны");
        }
        if (documents.length > 0 && documents.length < COPYWRITING_LIMITS.minTopPages) {
          queryNotes.push("прочитано меньше страниц, чем нужно для устойчивой медианы");
        }
        if (candidates.length > documents.length) {
          queryNotes.push(
            `не прочитано страниц: ${candidates.length - documents.length} (ошибки/не HTML)`,
          );
        }

        const terms =
          documents.length > 0
            ? buildCopywritingTerms(documents, { ourText, ourWordCount })
            : { terms: [], filteredByCoverage: 0, filteredByLength: 0, documents: 0 };

        if (terms.filteredByCoverage > 0) {
          queryNotes.push(
            `терминов ниже порога покрытия: ${terms.filteredByCoverage} — в ТЗ не попали`,
          );
        }

        rows.push({
          query,
          serp: {
            status: serp.status,
            provider: serp.provider,
            cached: serp.cached,
            top: candidates.length,
            checked: documents.length,
            failed: candidates.length - documents.length,
            error: serp.error,
          },
          documents: documents.length,
          volume: recommendedVolume(documents.map((document) => document.wordCount)),
          headings: clusterHeadings(
            documents.map((document) => ({ url: document.url, h2: document.h2 })),
          ),
          terms: terms.terms,
          highlights: collectHighlights(
            candidates.map((entry) => ({ url: entry.url, highlights: entry.highlights })),
          ),
          notes: queryNotes,
        });

        if (documents.length > 0) withDocuments += 1;
      }

      if (withDocuments === 0) {
        const first = rows.find((row) => row.serp.error !== null);
        const detail = first?.serp.error ?? "страницы ТОП не прочитаны";
        throw new JobError("source_unavailable", `copywriting_brief: ${detail}`);
      }

      const report: CopywritingBriefReport = {
        generatedAt: now.toISOString(),
        projectId,
        region,
        device,
        engine,
        topDepth,
        ourUrl,
        queries: rows,
        document: null,
        notes,
      };

      const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
      mkdirSync(outputDir, { recursive: true });
      const documentPath = resolve(outputDir, "copywriting-brief.docx");
      const document = buildCopywritingDocx(report);
      writeFileSync(documentPath, document);

      await store.replaceReport(ctx.job.runId, {
        template: "copywriting_brief",
        format: "docx",
        path: documentPath,
        evidenceComplete: false,
      });

      report.document = { format: "docx", path: documentPath, bytes: document.length };
      await store.updateRunManifest(ctx.job.runId, { copywritingBrief: report });

      ctx.log.info("copywriting brief finished", {
        queries: rows.length,
        withDocuments,
        documents: rows.reduce((sum, row) => sum + row.documents, 0),
        path: documentPath,
        bytes: document.length,
      });

      return { completeness: withDocuments / rows.length };
      } finally {
        await serpHandle?.close();
      }
    },
  };
}
