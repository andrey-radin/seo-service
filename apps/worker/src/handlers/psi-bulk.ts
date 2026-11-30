import { psiCheck, type FetchLike } from "@seo/integrations";
import { JobError, type PsiData } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-22 `psi_bulk`: массовая проверка PageSpeed Insights v5.
 *
 * Источники URL: явный список из payload или топ страниц завершённого краула
 * того же run. Каждый URL — отдельный вызов PSI; ошибка одного URL не роняет
 * прогон, а попадает в отчёт с причиной (§28: без выдуманных цифр).
 * Без GOOGLE_PSI_API_KEY — честный отказ (PSI работает и без ключа, но с
 * жёсткими лимитами; ключ повышает квоту).
 */

export interface PsiBulkHandlerOptions {
  fetchImpl?: FetchLike;
  /** Максимальный размер списка сверх схемы — защита от гонки квот. */
  maxUrls?: number;
}

export interface PsiVitalMetrics {
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
}

export interface PsiBulkRow {
  url: string;
  ok: boolean;
  error?: string;
  performance: number | null;
  seo: number | null;
  accessibility: number | null;
  bestPractices: number | null;
  /** Lab Lighthouse metrics; null means the request/data source is unavailable. */
  lab: PsiVitalMetrics | null;
  /** CrUX field metrics; null explicitly means field data is unavailable. */
  field: PsiVitalMetrics | null;
}

export interface PsiBulkReport {
  checkedAt: string;
  strategy: "mobile" | "desktop";
  checked: number;
  failed: number;
  rows: PsiBulkRow[];
  notes: string[];
  /** Явная деградация, когда ни один URL не удалось проверить. */
  status?: "unavailable";
  error?: string;
}

const DEFAULT_MAX_URLS = 50;
/** Задержка между вызовами PSI: бережём квоту без ключа (§10.5). */
const INTER_CALL_DELAY_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rowFromResult(url: string, result: Awaited<ReturnType<typeof psiCheck>>): PsiBulkRow {
  if (!result.ok || !result.data) {
    return {
      url,
      ok: false,
      error: result.error ?? "нет данных",
      performance: null,
      seo: null,
      accessibility: null,
      bestPractices: null,
      lab: null,
      field: null,
    };
  }
  const data = result.data as PsiData;
  return {
    url,
    ok: true,
    performance: data.scores.performance,
    seo: data.scores.seo,
    accessibility: data.scores.accessibility,
    bestPractices: data.scores.bestPractices,
    lab: {
      lcpMs: data.lab.lcpMs,
      cls: data.lab.cls,
      inpMs: data.lab.inpMs,
    },
    field: data.field === null ? null : {
      lcpMs: data.field.lcpMs,
      cls: data.field.cls,
      inpMs: data.field.inpMs,
    },
  };
}

export function createPsiBulkHandler(
  store: DomainStore,
  options: PsiBulkHandlerOptions = {},
): JobHandler {
  return {
    id: "psi_bulk",
    kinds: ["psi_bulk"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, env, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "psi_bulk: PSI — HTTP API, запустите в service-lane",
        );
      }

      const maxUrls = options.maxUrls ?? DEFAULT_MAX_URLS;
      const rawUrls = Array.isArray(job.payload.urls)
        ? (job.payload.urls as unknown[]).filter(
            (u): u is string => typeof u === "string" && u.length > 0,
          )
        : [];
      const strategy =
        job.payload.strategy === "desktop"
          ? ("desktop" as const)
          : ("mobile" as const);
      const fromCrawl = job.payload.fromCrawl !== false;
      const crawlLimitRaw = job.payload.crawlLimit;
      const crawlLimit =
        typeof crawlLimitRaw === "number" && Number.isFinite(crawlLimitRaw)
          ? Math.max(1, Math.min(50, Math.trunc(crawlLimitRaw)))
          : 10;

      let urls = [...rawUrls];
      const notes: string[] = [];
      if (urls.length === 0 && fromCrawl) {
        const pages = await store.listCrawlPages(job.runId, crawlLimit);
        urls = pages
          .map((page) => page.finalUrl ?? page.url)
          .filter((url): url is string => Boolean(url));
        if (urls.length === 0) {
          notes.push("краул пуст — проверьте, что прогон включает шаг crawl");
        }
      }
      if (urls.length > maxUrls) {
        notes.push(`список сокращён с ${urls.length} до ${maxUrls} URL`);
        urls = urls.slice(0, maxUrls);
      }
      if (urls.length === 0) {
        const message = "psi_bulk: нет URL для проверки";
        if (job.payload.optional === true) {
          await store.updateRunManifest(job.runId, {
            psiBulk: {
              status: "unavailable",
              checkedAt: new Date().toISOString(),
              strategy,
              checked: 0,
              failed: 0,
              rows: [],
              notes,
              error: message,
            },
          });
          log.warn("psi_bulk optional source unavailable", { reason: message });
          return { completeness: 0 };
        }
        throw new JobError("validation", message);
      }

      const rows: PsiBulkRow[] = [];
      for (const url of urls) {
        const result = await psiCheck({
          url,
          strategy,
          ...(env.GOOGLE_PSI_API_KEY ? { apiKey: env.GOOGLE_PSI_API_KEY } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        });
        rows.push(rowFromResult(url, result));
        if (rows.length < urls.length) await sleep(INTER_CALL_DELAY_MS);
      }

      const failed = rows.filter((row) => !row.ok).length;
      const report: PsiBulkReport = {
        checkedAt: new Date().toISOString(),
        strategy,
        checked: rows.length,
        failed,
        rows,
        notes,
        ...(rows.length > 0 && failed === rows.length
          ? { status: "unavailable" as const, error: "psi_bulk: все проверки PSI недоступны" }
          : {}),
      };
      await store.updateRunManifest(job.runId, { psiBulk: report });

      log.info("psi_bulk finished", {
        checked: rows.length,
        failed,
        strategy,
      });
      return { completeness: (rows.length - failed) / rows.length };
    },
  };
}
