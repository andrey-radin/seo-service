import { metrikaDaily, metrikaGoals, psiCheck, webmasterIndexing, webmasterLinks, type FetchLike } from "@seo/integrations";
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

/** F-T2-23: срез внешних ссылок Вебмастера (шаг `links` сценария мониторинга). */
export interface WebmasterLinksReport {
  checkedAt: string;
  result: IntegrationResult;
}

/** F-T2-20: шаг `traffic` сценария мониторинга — честный статус источников. */
export interface TrafficSyncReport {
  checkedAt: string;
  projectId: string | null;
  status: "ok" | "unavailable";
  periodDays: number;
  sources: { gsc: boolean; webmaster: boolean };
  goals: { totalVisits: number; byGoal: Record<string, number> } | null;
  notes: string[];
}

function payloadInt(payload: Record<string, unknown>, key: string, fallback: number): number {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(365, Math.trunc(value)))
    : fallback;
}

async function trafficSyncReport(
  ctx: JobContext,
  store: DomainStore,
  projectId: string | null,
  fetchImpl: FetchLike | undefined,
): Promise<TrafficSyncReport> {
  const { env } = ctx;
  const gsc = Boolean(env.GSC_ACCESS_TOKEN && env.GSC_SITE_URL);
  const webmaster = Boolean(env.YANDEX_WEBMASTER_TOKEN && env.YANDEX_WEBMASTER_HOST_ID);
  const metrika = Boolean(env.METRIKA_OAUTH_TOKEN && env.METRIKA_COUNTER_ID);
  const notes: string[] = [];
  const periodDays = payloadInt(ctx.job.payload, "periodDays", 28);

  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - periodDays + 1);
  const fmt = (date: Date) => date.toISOString().slice(0, 10);

  let saved = 0;
  let goals: TrafficSyncReport["goals"] = null;
  if (metrika && projectId) {
    const result = await metrikaDaily({
      token: env.METRIKA_OAUTH_TOKEN ?? "",
      counterId: env.METRIKA_COUNTER_ID ?? "",
      startDate: fmt(start),
      endDate: fmt(end),
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    if (result.ok && Array.isArray(result.data)) {
      saved = await store.saveTrafficDaily(
        (result.data as Array<{ date: string; sessions: number; users: number }>).map((row) => ({
          projectId,
          date: row.date,
          source: "metrika" as const,
          sessions: row.sessions,
          users: row.users,
        })),
      );
      notes.push(`Метрика: получено и сохранено дней ${saved}`);
      const goalResult = await metrikaGoals({
        token: env.METRIKA_OAUTH_TOKEN ?? "",
        counterId: env.METRIKA_COUNTER_ID ?? "",
        startDate: fmt(start),
        endDate: fmt(end),
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (goalResult.ok && goalResult.data && typeof goalResult.data === "object") {
        const rows = (goalResult.data as { goals?: unknown }).goals;
        if (Array.isArray(rows)) {
          const byGoal: Record<string, number> = {};
          let totalVisits = 0;
          for (const row of rows) {
            if (!row || typeof row !== "object") continue;
            const name = typeof (row as { goalName?: unknown }).goalName === "string"
              ? (row as { goalName: string }).goalName
              : "Цель";
            const visits = (row as { visits?: unknown }).visits;
            if (typeof visits !== "number" || !Number.isFinite(visits) || visits < 0) continue;
            byGoal[name] = (byGoal[name] ?? 0) + visits;
            totalVisits += visits;
          }
          goals = { totalVisits, byGoal };
          notes.push(`Метрика: целей ${Object.keys(byGoal).length}, визитов по целям ${totalVisits}`);
        }
      } else {
        notes.push(`Цели Метрики недоступны: ${goalResult.error ?? "нет данных"}`);
      }
    } else {
      notes.push(`Метрика недоступна: ${result.error ?? "нет данных"}`);
    }
  } else {
    notes.push(metrika ? "нет projectId — дневные срезы не куда сохранить" : "Метрика не подключена");
  }

  if (!gsc) notes.push("GSC OAuth отсутствует — данные GSC не запрашиваются");
  if (!webmaster) notes.push("Вебмастер не привязан — данные индексации не запрашиваются");
  notes.push("отчёт «Мониторинг» читает traffic_daily/webmaster_daily как есть и помечает пустоту «н/д»");

  return {
    checkedAt: new Date().toISOString(),
    projectId,
    status: saved > 0 ? "ok" : "unavailable",
    periodDays,
    sources: { gsc, webmaster },
    goals,
    notes,
  };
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

      if (payloadString(job.payload, "target") === "traffic") {
        // F-T2-20: шаг трафика сценария мониторинга. Токенов нет — честный
        // `unavailable`, а не выдуманные визиты; сценарий продолжается.
        const projectId = payloadString(job.payload, "projectId");
        const report = await trafficSyncReport(ctx, store, projectId, options.fetchImpl);
        await store.updateRunManifest(job.runId, { trafficSync: report });
        ctx.log.info("traffic sync", {
          projectId,
          status: report.status,
          gsc: report.sources.gsc,
          webmaster: report.sources.webmaster,
        });
        return { completeness: report.status === "ok" ? 1 : 0 };
      }

      if (payloadString(job.payload, "target") === "webmaster_links") {
        // F-T2-23: срез внешних ссылок Вебмастера для сценария мониторинга.
        // Без OAuth-токена/host_id — честный unavailable, сценарий продолжается.
        const links = env.YANDEX_WEBMASTER_TOKEN && env.YANDEX_WEBMASTER_HOST_ID
          ? await webmasterLinks({
              token: env.YANDEX_WEBMASTER_TOKEN,
              hostId: env.YANDEX_WEBMASTER_HOST_ID,
              limit: 100,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            })
          : unavailable(
              "webmaster",
              "Яндекс.Вебмастер: нет привязки проекта",
              "Нужны OAuth-токен и host_id — без них ссылки не запрашиваются (не симулируются)",
            );
        const report: WebmasterLinksReport = {
          checkedAt: new Date().toISOString(),
          result: links,
        };
        await store.updateRunManifest(job.runId, { webmasterLinks: report });
        ctx.log.info("webmaster links fetched", { ok: links.ok });
        return { completeness: links.ok ? 1 : 0 };
      }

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
