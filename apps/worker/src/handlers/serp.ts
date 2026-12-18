import { JobError } from "@seo/shared";
import { fetchPage } from "@seo/crawler";
import type { SerpFailureReason } from "@seo/serp";
import type { SerpPositionInput } from "@seo/db";
import { createSerpTransport } from "../browser/serp-transport";
import { createSerpMetricsRunner } from "./serp-metrics";
import {
  buildSerpTargets,
  collectSerpTarget,
  jobErrorFor,
  type SerpHandlerOptions,
  type SerpUnitReport,
} from "./serp-core";
import { emitRunNotification } from "./run-notify";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-01/F-T2-02: SERP-сбор (точечная позиция и ТОП-URL).
 *
 * Одна unit-джоба = один запрос (или набор фраз в режиме tracked_keywords).
 * Organic отделён от serp_features, позиция — 1-based индекс в organic,
 * `not_found` даёт `position=null` (не 0 и не 100). Выдача кэшируется на 24ч;
 * повторный анализ/отчёт не делает новый запрос.
 *
 * Честность: cloud без ключа → `source_unavailable`, browser без Playwright или
 * без SERP_BROWSER_ENABLED → `engine_unavailable`. Фикстуры (тесты/e2e)
 * помечаются `provider: "fixture:*"`. `mode=serp_metrics` (F-T2-03) уходит в
 * отдельный раннер того же kind.
 *
 * GAP-02 (§11.1, F5b): в browser-lane при SERP_BROWSER_ENABLED=true джоба
 * поднимает Playwright-транспорт (pacing из SERP_PACING_MS), разбирает HTML
 * выдачи Яндекса/Google; капча и login — честный отказ без имитации (§28).
 */

export { SERP_LIMITS } from "./serp-core";
export type {
  SerpHandlerOptions,
  SerpStatus,
  SerpTarget,
  SerpUnitReport,
} from "./serp-core";

function toPositionRecord(report: SerpUnitReport, date: string): SerpPositionInput {
  return {
    phrase: report.query,
    region: report.region,
    device: report.device,
    engine: report.engine,
    date,
    organicPosition: report.organicPosition,
    rankingUrl: report.rankingUrl,
    ourUrls: report.ourUrls,
    serpFeatures: { ...report.features },
    status: report.status,
    depthChecked: report.depthChecked,
  };
}

export function createSerpHandler(
  store: DomainStore,
  options: SerpHandlerOptions = {},
): JobHandler {
  const runMetrics = createSerpMetricsRunner(store, options, {
    loader: options.fetchPageImpl ?? fetchPage,
  });

  async function collect(ctx: JobContext, opts: SerpHandlerOptions): Promise<HandlerResult> {
    const targets = await buildSerpTargets(ctx, store, opts);
    const reports: SerpUnitReport[] = [];
    const failures: Array<{ reason: SerpFailureReason; detail: string }> = [];
    const date = (opts.now?.() ?? new Date()).toISOString().slice(0, 10);

    for (const target of targets) {
      if (ctx.signal.aborted) {
        throw new JobError("cancelled", "serp aborted between queries");
      }
      const report = await collectSerpTarget(ctx, store, target, opts);
      reports.push(report);
      await store.appendRunManifestItem(ctx.job.runId, "serp", report);
      if (report.status === "unavailable") {
        failures.push({
          reason: (report.error?.split(":")[0] as SerpFailureReason) ?? "source_unavailable",
          detail: `query=${report.query}: ${report.error ?? "недоступно"}`,
        });
      }
    }

    const projectId = targets.find((target) => target.projectId)?.projectId ?? null;
    if (ctx.job.kind === "serp_position_check" && projectId) {
      const records = reports
        .filter((report) => report.status !== "unavailable")
        .map((report) => toPositionRecord(report, date));
      if (records.length > 0) {
        await store.saveSerpPositions({ projectId, records });
      }
    }

    const found = reports.filter((report) => report.status === "found").length;
    const notFound = reports.filter((report) => report.status === "not_found").length;
    ctx.log.info("serp finished", {
      kind: ctx.job.kind,
      queries: reports.length,
      found,
      notFound,
      unavailable: failures.length,
      cached: reports.filter((report) => report.cached).length,
    });

    if (failures.length > 0) {
      await emitRunNotification(ctx, store, {
        projectId,
        kind: "source_unavailable",
        severity: "warning",
        titleRu: `SERP: недоступно ${failures.length} из ${reports.length} запросов`,
        bodyRu: failures.slice(0, 5).map((failure) => failure.detail).join("; ").slice(0, 2_000),
        entityType: "run",
        entityId: ctx.job.runId,
        actionRequired: false,
      });
    }

    if (failures.length === reports.length && reports.length > 0) {
      const first = failures[0];
      const partialOk = ctx.job.payload.partialOk === true;
      if (!partialOk && first) throw jobErrorFor(first.reason, first.detail);
      if (partialOk) {
        ctx.log.warn("serp: источник недоступен целиком, сценарий продолжается", {
          queries: reports.length,
          reason: first?.reason ?? "source_unavailable",
        });
      }
    }
    if (failures.length > 0) {
      ctx.log.warn("serp partial", {
        queries: reports.length,
        unavailable: failures.length,
      });
    }

    return {
      completeness: reports.length === 0 ? 0 : (reports.length - failures.length) / reports.length,
    };
  }

  return {
    id: "serp",
    kinds: ["serp_collect", "serp_position_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.payload.mode === "serp_metrics") {
        if (ctx.job.lane === "browser" && !options.fixtures) {
          throw new JobError(
            "engine_unavailable",
            "serp: metrics использует HTTP-загрузчик страниц, не браузер",
          );
        }
        return runMetrics(ctx);
      }

      if (ctx.job.lane === "browser" && !options.fixtures) {
        // GAP-02: browser-метод доступен только при явном capability-флаге —
        // без Chrome/Playwright на машине джоба падает честно, а не в пустую выдачу.
        if (ctx.env.SERP_BROWSER_ENABLED !== true) {
          throw new JobError(
            "engine_unavailable",
            "serp: browser-метод выключен (SERP_BROWSER_ENABLED=false) — используйте method=cloud",
          );
        }
        const transport = options.createSerpTransport
          ? await options.createSerpTransport()
          : await createSerpTransport({ pacingMs: ctx.env.SERP_PACING_MS });
        try {
          return await collect(ctx, { ...options, browserTransport: (url) => transport.fetchHtml(url) });
        } finally {
          await transport.close();
        }
      }

      return collect(ctx, options);
    },
  };
}
