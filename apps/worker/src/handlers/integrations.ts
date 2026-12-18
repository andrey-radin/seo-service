import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildXlsx, type XlsxCellValue } from "@seo/reports";
import { gscQueries, isGoogleHttpUnauthorized, metrikaDaily, metrikaGoals, metrikaReferrers, psiCheck, webmasterDaily, webmasterIndexing, webmasterLinks, webmasterQueries, webmasterRegions, type FetchLike, type GoogleAccessTokenProvider, type MetrikaRefererRow, type WebmasterLink, type WebmasterQueryRow, type WebmasterSortBy } from "@seo/integrations";
import { JobError, loadMasterKey, safeIntegrationResult, type IntegrationResult, type MasterKey, type Env } from "@seo/shared";
import type { ProjectCredentialProvider, ProjectIntegrationBinding } from "@seo/db";
import { createGscTokenProvider } from "../gsc-auth";
import { emitRunNotification } from "./run-notify";
import { buildAiReferralCsv, buildAiReferralReport } from "./ai-referrals";
import { BACKLINK_LIMITS, buildBacklinkProfile, buildBacklinkProfileCsv } from "./backlinks";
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
  /** Один провайдер на процесс (main.ts); в тестах создаётся лениво из ctx.env. */
  gscTokenProvider?: GoogleAccessTokenProvider;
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
  gscTokenProvider: GoogleAccessTokenProvider,
): Promise<TrafficSyncReport> {
  const { env } = ctx;
  const gsc = Boolean(env.GSC_SITE_URL && gscTokenProvider.configured);
  const webmasterRes = await resolveYandex(ctx, store, projectId, "yandex_webmaster");
  const webmasterHostId = webmasterRes.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
  const webmaster = Boolean(webmasterRes.token && webmasterHostId);
  const metrikaRes = await resolveYandex(ctx, store, projectId, "yandex_metrika");
  const metrikaCounterId = metrikaRes.integration?.metrikaCounterId ?? env.METRIKA_COUNTER_ID ?? null;
  const metrikaToken = metrikaRes.token;
  const metrika = Boolean(metrikaToken && metrikaCounterId);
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
      token: metrikaToken ?? "",
      counterId: metrikaCounterId ?? "",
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
      const goalIds = Array.isArray(ctx.job.payload.goalIds)
        ? ctx.job.payload.goalIds.filter((v): v is string => typeof v === "string" && v.length > 0)
        : undefined;
      const goalResult = await metrikaGoals({
        token: metrikaToken ?? "",
        counterId: metrikaCounterId ?? "",
        startDate: fmt(start),
        endDate: fmt(end),
        ...(goalIds && goalIds.length > 0 ? { goalIds } : {}),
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
          notes.push(
            `Метрика: целей ${Object.keys(byGoal).length}, визитов по целям ${totalVisits}`
            + (goalIds && goalIds.length > 0 ? " (отфильтровано по goalIds)" : " (все цели счётчика)"),
          );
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

  const status: TrafficSyncReport["status"] = saved > 0 ? "ok" : "unavailable";
  if (status === "unavailable" || !gsc || !webmaster) {
    await emitRunNotification(ctx, store, {
      projectId,
      kind: "source_unavailable",
      severity: "warning",
      titleRu: "Мониторинг: часть источников недоступна",
      bodyRu: notes.slice(0, 5).join("; ").slice(0, 2_000),
      entityType: "run",
      entityId: ctx.job.runId,
      actionRequired: false,
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    projectId,
    status,
    periodDays,
    sources: { gsc, webmaster },
    goals,
    notes,
  };
}

function tryMasterKey(env: Env): MasterKey | null {
  try {
    return loadMasterKey(env.MASTER_KEY_PATH, env.MASTER_KEY_VERSION);
  } catch {
    return null;
  }
}

/** per-project credential + binding, затем env fallback. */
async function resolveYandex(
  ctx: JobContext,
  store: DomainStore,
  projectId: string | null,
  provider: ProjectCredentialProvider,
): Promise<{ token: string | null; integration: ProjectIntegrationBinding | null }> {
  let integration: ProjectIntegrationBinding | null = null;
  let savedToken: string | null = null;
  if (projectId) {
    const workspaceId = await store.getProjectWorkspaceId(projectId).catch(() => null);
    if (workspaceId) {
      if (store.getProjectIntegration) integration = await store.getProjectIntegration(workspaceId, projectId).catch(() => null);
      const key = tryMasterKey(ctx.env);
      if (key && store.getProjectYandexToken) savedToken = await store.getProjectYandexToken(workspaceId, projectId, provider, key).catch(() => null);
    }
  }
  const envToken = provider === "yandex_webmaster" ? ctx.env.YANDEX_WEBMASTER_TOKEN : ctx.env.METRIKA_OAUTH_TOKEN;
  return { token: savedToken ?? envToken ?? null, integration };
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
  let gscTokenProvider = options.gscTokenProvider ?? null;
  const resolveGscProvider = (env: Env): GoogleAccessTokenProvider => {
    if (!gscTokenProvider) {
      gscTokenProvider = createGscTokenProvider(env, {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    }
    return gscTokenProvider;
  };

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
        const report = await trafficSyncReport(ctx, store, projectId, options.fetchImpl, resolveGscProvider(env));
        await store.updateRunManifest(job.runId, { trafficSync: report });
        ctx.log.info("traffic sync", {
          projectId,
          status: report.status,
          gsc: report.sources.gsc,
          webmaster: report.sources.webmaster,
        });
        return { completeness: report.status === "ok" ? 1 : 0 };
      }

      if (payloadString(job.payload, "target") === "ai_referrals") {
        // P1: трафик из ИИ-ассистентов по referer-домену Метрики.
        const projectId = payloadString(job.payload, "projectId");
        const periodDays = payloadInt(job.payload, "periodDays", 28);
        const end = new Date(); end.setUTCDate(end.getUTCDate() - 1);
        const start = new Date(end); start.setUTCDate(start.getUTCDate() - periodDays + 1);
        const fmt = (date: Date): string => date.toISOString().slice(0, 10);
        const metrikaRes = await resolveYandex(ctx, store, projectId, "yandex_metrika");
        const counterId = metrikaRes.integration?.metrikaCounterId ?? env.METRIKA_COUNTER_ID ?? null;
        const notes: string[] = [];
        let referers: MetrikaRefererRow[] = [];
        if (!metrikaRes.token || !counterId) {
          notes.push("Метрика не подключена: нужны OAuth-токен и номер счётчика");
        } else {
          const result = await metrikaReferrers({
            token: metrikaRes.token,
            counterId,
            startDate: fmt(start),
            endDate: fmt(end),
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          });
          if (!result.ok) notes.push(`Метрика недоступна: ${result.error ?? "нет данных"}`);
          else referers = (result.data as MetrikaRefererRow[] | undefined) ?? [];
        }
        const report = buildAiReferralReport(referers, { periodDays, counterId });
        report.notes.push(...notes);
        const outputDir = resolve(ctx.env.REPORTS_DIR, job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "ai-referrals.csv");
        writeFileSync(csvPath, buildAiReferralCsv(report), "utf8");
        const reportId = await store.replaceReport(job.runId, {
          template: "ai_referrals",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(job.runId, { aiReferrals: { ...report, csvPath, reportId } });
        ctx.log.info("ai referrals finished", {
          projectId,
          status: report.status,
          sources: report.totals.sourcesMatched,
          aiVisits: report.totals.aiVisits,
          share: report.totals.aiShare,
        });
        return { completeness: report.status === "ok" ? 1 : 0 };
      }

      if (payloadString(job.payload, "target") === "backlinks") {
        // P1: ссылочный профиль из выборки внешних ссылок Вебмастера.
        const projectId = payloadString(job.payload, "projectId");
        if (!projectId) throw new JobError("validation", "integration_sync: backlinks требует projectId");
        const rawMax = job.payload.maxLinks;
        const maxLinks =
          typeof rawMax === "number" && Number.isFinite(rawMax)
            ? Math.min(BACKLINK_LIMITS.maxLinks, Math.max(1, Math.trunc(rawMax)))
            : BACKLINK_LIMITS.defaultMaxLinks;
        const webmaster = await resolveYandex(ctx, store, projectId, "yandex_webmaster");
        const hostId = webmaster.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
        const links: WebmasterLink[] = [];
        let total: number | null = null;
        const notes: string[] = [];
        if (!webmaster.token || !hostId) {
          notes.push("Вебмастер не подключён: нужны OAuth-токен и host_id");
        } else {
          let offset = 0;
          while (links.length < maxLinks) {
            const limit = Math.min(BACKLINK_LIMITS.pageSize, maxLinks - links.length);
            const result = await webmasterLinks({
              token: webmaster.token,
              hostId,
              offset,
              limit,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            });
            if (!result.ok) {
              notes.push(`Вебмастер-ссылки недоступны: ${result.error ?? "нет данных"}`);
              break;
            }
            const data = result.data as { total?: number | null; links?: WebmasterLink[] } | undefined;
            if (total === null && typeof data?.total === "number") total = data.total;
            const page = data?.links ?? [];
            links.push(...page);
            offset += page.length;
            if (page.length < limit) break;
            if (total !== null && offset >= total) break;
          }
        }
        const report = buildBacklinkProfile(projectId, links, {
          hostId: hostId ?? "-",
          total,
          maxLinks,
          status: webmaster.token && hostId ? "ok" : "unavailable",
          notes,
        });
        const outputDir = resolve(ctx.env.REPORTS_DIR, job.runId);
        mkdirSync(outputDir, { recursive: true });
        const csvPath = resolve(outputDir, "backlinks.csv");
        writeFileSync(csvPath, buildBacklinkProfileCsv(report), "utf8");
        const reportId = await store.replaceReport(job.runId, {
          template: "backlinks",
          format: "csv",
          path: csvPath,
          evidenceComplete: false,
        });
        await store.updateRunManifest(job.runId, { backlinks: { ...report, csvPath, reportId } });
        ctx.log.info("backlink profile finished", {
          projectId,
          fetched: report.fetched,
          donors: report.uniqueDonors,
          truncated: report.truncated,
        });
        return { completeness: report.fetched > 0 ? 1 : 0 };
      }

      if (payloadString(job.payload, "target") === "webmaster_links") {
        // F-T2-23: срез внешних ссылок Вебмастера для сценария мониторинга.
        // Без OAuth-токена/host_id — честный unavailable, сценарий продолжается.
        const projectId = payloadString(job.payload, "projectId");
        const webmaster = await resolveYandex(ctx, store, projectId, "yandex_webmaster");
        const hostId = webmaster.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
        const links = webmaster.token && hostId
          ? await webmasterLinks({
              token: webmaster.token,
              hostId,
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

      if (payloadString(job.payload, "target") === "webmaster_region") {
        // GAP-04 F-T1-17: `/regions/` в API v4 нет (404), в `GET /hosts/{id}` поля
        // региона нет. Ближайший честный сигнал — `/pro/regions` (регионы, по которым
        // для хоста доступна выгрузка данных; требует PRO-доступа). Если он недоступен,
        // показываем привязку из настроек проекта; выдумывать «регион сайта» запрещено (§28).
        const projectId = payloadString(job.payload, "projectId");
        const configured = projectId ? await store.getProjectRegion(projectId).catch(() => null) : null;
        const configuredRegions = [
          ...new Set([
            ...(configured?.wordstatRegion ? [configured.wordstatRegion] : []),
            ...(configured?.settingsRegions ?? []),
          ]),
        ];
        const notes: string[] = [];
        let webmasterRegionRows: Array<{ id: number; name: string }> = [];
        let status: "bound" | "project_setting" | "unbound" | "unavailable";
        let reason: string | null = null;

        if (!projectId) {
          status = "unavailable";
          reason = "Нет projectId — привязку региона определить не по чему";
        } else {
          const webmaster = await resolveYandex(ctx, store, projectId, "yandex_webmaster");
          const hostId = webmaster.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
          if (webmaster.token && hostId) {
            const regionsResult = await webmasterRegions({
              token: webmaster.token,
              hostId,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            });
            if (regionsResult.ok) {
              webmasterRegionRows = (regionsResult.data as { regions?: Array<{ id: number; name: string }> })?.regions ?? [];
              if (webmasterRegionRows.length > 0) {
                status = "bound";
              } else {
                notes.push("Вебмастер: по хосту нет регионов выгрузки");
                status = configuredRegions.length > 0 ? "project_setting" : "unbound";
              }
            } else {
              notes.push(`Вебмастер: ${regionsResult.error ?? "справочник регионов недоступен"}`);
              status = configuredRegions.length > 0 ? "project_setting" : "unbound";
            }
          } else {
            notes.push("Вебмастер не подключён: нужны OAuth-токен и host_id");
            status = configuredRegions.length > 0 ? "project_setting" : "unbound";
          }
          if (status !== "bound") {
            reason = configuredRegions.length > 0
              ? `${notes.join("; ") || "Справочник Вебмастера недоступен"}; привязка взята из настроек проекта`
              : "Ни Вебмастер, ни настройки проекта не задают регион";
          }
        }

        const report = {
          source: status === "bound" ? ("webmaster" as const) : ("project_settings" as const),
          status,
          webmasterRegions: webmasterRegionRows,
          configuredRegions,
          reason,
          notes,
          endpointsChecked: ["/regions/", "/pro/regions"],
          checkedAt: new Date().toISOString(),
        };
        await store.updateRunManifest(job.runId, { regionBinding: report });
        ctx.log.info("region binding", { projectId, status, webmasterRegions: webmasterRegionRows.length, configuredRegions: configuredRegions.length });
        return { completeness: status === "bound" || status === "project_setting" ? 1 : 0 };
      }

      if (payloadString(job.payload, "target") === "queries") {
        // GAP-01 F-T1-07: реальные запросы Вебмастер/GSC, без URL-краула.
        const projectId = payloadString(job.payload, "projectId");
        const source = payloadString(job.payload, "source") ?? "both";
        const periodDays = Math.max(1, Math.min(180, payloadInt(job.payload, "periodDays", 28)));
        const limitRaw = job.payload.limit;
        const limit = typeof limitRaw === "number" && Number.isFinite(limitRaw) ? Math.max(1, Math.min(10_000, Math.trunc(limitRaw))) : 1000;
        const sortRaw = payloadString(job.payload, "sortBy");
        const sortBy: WebmasterSortBy = sortRaw === "clicks" || sortRaw === "ctr" || sortRaw === "position" ? sortRaw : "impressions";
        const wantWebmaster = source === "webmaster" || source === "both";
        const wantGsc = source === "gsc" || source === "both";

        const end = new Date(); end.setUTCDate(end.getUTCDate() - 1);
        const start = new Date(end); start.setUTCDate(start.getUTCDate() - periodDays + 1);
        const fmt = (date: Date): string => date.toISOString().slice(0, 10);
        const startDate = fmt(start); const endDate = fmt(end);

        const notes: string[] = [];
        const unavailableSources: string[] = [];
        const keywordSets: Array<{ source: string; setId: string; inserted: number }> = [];
        let saved = 0; let webmasterDailySaved = 0; let rows: WebmasterQueryRow[] = [];

        if (!projectId) {
          unavailableSources.push("projectId");
          notes.push("Нет projectId — keyword_set/webmaster_daily не куда сохранить");
        } else if (wantWebmaster) {
          const webmaster = await resolveYandex(ctx, store, projectId, "yandex_webmaster");
          const hostId = webmaster.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
          if (!webmaster.token || !hostId) {
            unavailableSources.push("webmaster");
            notes.push("Вебмастер не подключён: нужны OAuth-токен и webmaster_host_id");
          } else {
            const result = await webmasterQueries({ token: webmaster.token, hostId, startDate, endDate, limit, sortBy, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
            if (!result.ok) { unavailableSources.push("webmaster"); notes.push(`Вебмастер-запросы недоступны: ${result.error ?? "нет данных"}`); }
            else {
              rows = (result.data as { queries?: WebmasterQueryRow[] })?.queries ?? [];
              const kw = await store.saveKeywordSet({ projectId, name: `Вебмастер ${startDate}..${endDate}`, source: "webmaster", keywords: rows.map((r) => ({ phrase: r.query })) });
              keywordSets.push({ source: "webmaster", setId: kw.setId, inserted: kw.inserted }); saved += kw.inserted;
              const daily = await webmasterDaily({ token: webmaster.token, hostId, startDate, endDate, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
              if (!daily.ok) notes.push(`Вебмастер webmaster_daily недоступен: ${daily.error ?? "нет данных"}`);
              else {
                const dailyRows = (daily.data as { rows?: Array<{ date: string; impressions: number; clicks: number; ctr: number | null; avgPosition: number | null }> })?.rows ?? [];
                webmasterDailySaved = await store.saveWebmasterDaily(dailyRows.map((r) => ({ projectId, date: r.date, impressions: r.impressions, clicks: r.clicks, ctr: r.ctr, avgPosition: r.avgPosition })));
              }
            }
          }
        }

        if (wantGsc && projectId) {
          const gscProvider = resolveGscProvider(env);
          const siteUrl = env.GSC_SITE_URL ?? "";
          if (!gscProvider.configured || !siteUrl) { unavailableSources.push("gsc"); notes.push("GSC OAuth отсутствует — данные GSC не запрашиваются"); }
          else {
            const outcome = await gscProvider.run(
              (token) => gscQueries({ token, siteUrl, startDate, endDate, limit, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) }),
              (res) => !res.ok && isGoogleHttpUnauthorized(res.error),
            );
            if (!outcome.ok) {
              unavailableSources.push("gsc");
              notes.push(`GSC OAuth недоступен: ${outcome.error}`);
            } else {
              const result = outcome.result;
              if (!result.ok) { unavailableSources.push("gsc"); notes.push(`GSC-запросы недоступны: ${result.error ?? "нет данных"}`); }
              else {
                const gscRows = (result.data as { queries?: Array<{ query: string }> })?.queries ?? [];
                const kw = await store.saveKeywordSet({ projectId, name: `GSC ${startDate}..${endDate}`, source: "gsc", keywords: gscRows.map((r) => ({ phrase: r.query })) });
                keywordSets.push({ source: "gsc", setId: kw.setId, inserted: kw.inserted }); saved += kw.inserted;
              }
            }
          }
        } else if (wantGsc && !projectId) { unavailableSources.push("gsc"); }

        // --- XLSX-выгрузка (F-T1-07): файл в REPORTS_DIR, путь в манифесте ---
        let xlsxPath: string | undefined;
        if (rows.length > 0) {
          const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
          mkdirSync(outputDir, { recursive: true });
          const xlsxFile = `webmaster-queries-${startDate}..${endDate}.xlsx`;
          const xlsxFilePath = resolve(outputDir, xlsxFile);

          const sheet: XlsxCellValue[][] = [
            ["Запрос", "Показы", "Клики", "CTR", "Ср. позиция показа", "Ср. позиция клика"],
            ...rows.map((r): XlsxCellValue[] => [r.query, r.impressions, r.clicks, r.ctr, r.avgShowPosition, r.avgClickPosition]),
          ];

          writeFileSync(xlsxFilePath, buildXlsx({ sheets: [{ name: "Запросы", rows: sheet }] }));
          xlsxPath = xlsxFile;
          await store.replaceReport(job.runId, {
            template: "webmaster_queries",
            format: "xlsx",
            path: xlsxFilePath,
            evidenceComplete: false,
          });
        }

        const report = { source, periodDays, limit, sortBy, startDate, endDate, saved, webmasterDailySaved, keywordSets, rows, unavailableSources, notes, xlsxPath };
        await store.updateRunManifest(job.runId, { webmasterQueries: report });
        log.info("webmaster queries", { projectId, source, saved, webmasterDailySaved, unavailableSources });
        return { completeness: saved > 0 || webmasterDailySaved > 0 ? 1 : 0 };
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
      const webmasterProjectId = payloadString(job.payload, "projectId");
      const webmaster = await resolveYandex(ctx, store, webmasterProjectId, "yandex_webmaster");
      const hostId = webmaster.integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
      if (webmaster.token && hostId) {
        yandex = await webmasterIndexing({
          token: webmaster.token,
          hostId,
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
