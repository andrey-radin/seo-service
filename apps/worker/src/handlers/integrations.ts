import { psiCheck, webmasterIndexing, type FetchLike } from "@seo/integrations";
import { JobError, safeIntegrationResult, type IntegrationResult } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-14, шаг `integrations`: Яндекс/PSI для главной страницы прогона.
 *
 * Внешние данные не симулируются (§28): без `GOOGLE_PSI_API_KEY` PSI честно
 * возвращает отказ, без OAuth-токена Вебмастера — `unavailable`. Шаг не роняет
 * run: отчёт получит статус и причину, а не выдуманные цифры.
 *
 * Результат run-scoped и пишется в `runs.manifest.integrations`; отдельной
 * таблицы §5.2 под интеграционные срезы не предусматривает.
 */

export interface IntegrationsHandlerOptions {
  fetchImpl?: FetchLike;
}

export interface IntegrationsReport {
  checkedAt: string;
  url: string;
  psi: IntegrationResult;
  yandex: IntegrationResult;
  notes: string[];
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function unavailable(kind: "psi" | "webmaster", summary: string, error: string): IntegrationResult {
  return safeIntegrationResult({ ok: false, kind, summary, error });
}

export function createIntegrationsHandler(
  store: DomainStore,
  options: IntegrationsHandlerOptions = {},
): JobHandler {
  return {
    id: "integration_sync",
    kinds: ["integration_sync"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, env, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "integration_sync: интеграции не требуют браузера — запустите в service-lane",
        );
      }

      let url = payloadString(job.payload, "url");
      if (url === null) {
        const pages = await store.listCrawlPages(job.runId, 1);
        url = pages[0]?.finalUrl ?? pages[0]?.url ?? null;
      }
      if (url === null) {
        throw new JobError("validation", "integration_sync: нет URL — краул пуст и payload.url не задан");
      }

      const notes: string[] = [];

      const psi = await psiCheck({
        url,
        ...(env.GOOGLE_PSI_API_KEY ? { apiKey: env.GOOGLE_PSI_API_KEY } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      if (!psi.ok) notes.push(`PSI недоступен: ${psi.error ?? "нет данных"}`);

      let yandex: IntegrationResult;
      if (env.YANDEX_WEBMASTER_TOKEN && env.YANDEX_WEBMASTER_HOST_ID) {
        yandex = await webmasterIndexing({
          token: env.YANDEX_WEBMASTER_TOKEN,
          hostId: env.YANDEX_WEBMASTER_HOST_ID,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        });
        if (!yandex.ok) notes.push(`Вебмастер недоступен: ${yandex.error ?? "нет данных"}`);
      } else {
        yandex = unavailable(
          "webmaster",
          "Яндекс.Вебмастер: нет привязки проекта",
          "Нужны OAuth-токен и host_id — без них данные не запрашиваются (не симулируются)",
        );
        notes.push("Вебмастер: нет OAuth-токена/host_id — срез индексации недоступен");
      }

      const report: IntegrationsReport = {
        checkedAt: new Date().toISOString(),
        url,
        psi,
        yandex,
        notes,
      };
      await store.updateRunManifest(job.runId, { integrations: report });

      log.info("integrations finished", {
        url,
        psi: psi.ok,
        yandex: yandex.ok,
        notes: notes.length,
      });

      return { completeness: 1 };
    },
  };
}
