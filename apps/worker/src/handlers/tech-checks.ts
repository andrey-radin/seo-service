import { JobError } from "@seo/shared";
import {
  CrawlAbortedError,
  fetchPage,
  type FetchResult,
  type TlsInfo,
} from "@seo/crawler";
import { mapWithConcurrency } from "./concurrency";
import { DEFAULT_MAX_URLS, uniqueUrls } from "./urls";
import { openPageLoader, type RenderTransportFactory, type ResolveHost } from "../browser/render-loader";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T1-12 «Технические проверки URL»: код ответа, TTFB, размер, redirect-цепочка,
 * TLS-сертификат и security-заголовки.
 *
 * `renderJs=true` (browser-lane) сохраняет HTTP-поля (статус, TLS, цепочка,
 * заголовки) и дополнительно рендерит финальную страницу браузером — результат
 * в `row.rendered`. Данные берутся только из настоящего HTTP-ответа, TLS-поля —
 * из TLS-сокета, а не «предполагаются». Результат run-scoped и пишется в
 * `runs.manifest.techChecks` (отдельной таблицы §5.2 не предусматривает).
 */

export const TECH_CHECK_LIMITS = {
  /** TTFB, после которого строка получает issue «медленно». */
  ttfbWarnMs: 1_500,
  /** Порог предупреждения о скором истечении сертификата, дней. */
  tlsExpiryWarnDays: 30,
  /** Сколько redirect-хопов разворачивать вручную. */
  maxRedirectHops: 10,
} as const;

const MAX_CONCURRENCY = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Проверяемые security-заголовки (§11.2). */
export const SECURITY_HEADERS = [
  "strict-transport-security",
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
] as const;

export type SecurityHeaderName = (typeof SECURITY_HEADERS)[number];

export interface SecurityHeaderCheck {
  name: SecurityHeaderName;
  present: boolean;
  value: string | null;
}

export interface TlsCheck {
  authorized: boolean | null;
  authorizationError: string | null;
  validFrom: string | null;
  validTo: string | null;
  daysRemaining: number | null;
  subject: string | null;
  issuer: string | null;
  protocol: string | null;
  issues: string[];
}

export interface RedirectHop {
  url: string;
  status: number;
  /** Абсолютная цель Location; null — не редирект. */
  location: string | null;
  ttfbMs: number;
}

/** Результат JS-рендера финальной страницы (только при renderJs=true). */
export interface TechCheckRendered {
  status: number | null;
  ttfbMs: number | null;
  bytes: number | null;
  contentType: string | null;
  error: string | null;
}

export interface TechCheckRow {
  url: string;
  finalUrl: string | null;
  status: number | null;
  ok: boolean;
  https: boolean;
  /** TTFB последнего ответа, мс. */
  ttfbMs: number | null;
  /** Сумма TTFB всех хопов — честная нижняя оценка времени цепочки. */
  chainTtfbMs: number | null;
  bytes: number | null;
  contentType: string | null;
  /** Цепочка хопов: первый — запрошенный URL. */
  redirects: RedirectHop[];
  /** Количество переходов (хопов минус один). */
  redirectCount: number;
  tls: TlsCheck | null;
  securityHeaders: SecurityHeaderCheck[] | null;
  issues: string[];
  error: string | null;
  /** Присутствует только при renderJs=true в browser-lane. */
  rendered?: TechCheckRendered | null;
}

export interface TechChecksSummary {
  statusOk: number;
  statusError: number;
  https: number;
  http: number;
  redirected: number;
  redirectsTotal: number;
  loops: number;
  tlsIssues: number;
  slow: number;
  missingHeaders: Record<string, number>;
  averageTtfbMs: number | null;
  maxTtfbMs: number | null;
}

export interface TechChecksReport {
  checkedAt: string;
  urlCount: number;
  checked: number;
  failed: number;
  options: {
    followRedirects: boolean;
    checkSsl: boolean;
    checkHeaders: boolean;
    maxRedirectHops: number;
    ttfbWarnMs: number;
    tlsExpiryWarnDays: number;
  };
  summary: TechChecksSummary;
  rows: TechCheckRow[];
}

export interface TechChecksInput {
  urls: readonly string[];
  followRedirects: boolean;
  checkSsl: boolean;
  checkHeaders: boolean;
  thresholds: Readonly<Record<string, number>>;
}

export interface TechChecksDeps {
  loader: typeof fetchPage;
  /** Дополнительный рендер-загрузчик финальной страницы (browser-lane). */
  renderLoader?: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  maxUrls?: number;
  maxRedirectHops?: number;
  signal?: AbortSignal;
}

export interface ChainResult {
  hops: RedirectHop[];
  final: FetchResult | null;
  /** Ошибка транспорта/цепочки; метрики последнего хопа при этом сохраняются. */
  error: string | null;
  loop: boolean;
}

function headerValue(page: FetchResult, name: string): string | null {
  const value = page.headers[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Ручной проход по цепочке: каждый хоп — отдельный запрос с `maxRedirects: 0`,
 * поэтому видно статус каждого перехода, а не только финал.
 * `followRedirects=false` — один запрос, ответ (даже 301) становится результатом.
 */
export async function followChain(
  loader: typeof fetchPage,
  url: string,
  options: {
    timeoutMs: number;
    maxBytes: number;
    maxRedirectHops: number;
    followRedirects: boolean;
    signal?: AbortSignal;
  },
): Promise<ChainResult> {
  const hops: RedirectHop[] = [];
  const seen = new Set<string>([url]);
  let current = url;

  for (;;) {
    let page: FetchResult;
    try {
      page = await loader(current, {
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        maxRedirects: 0,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (error instanceof CrawlAbortedError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { hops, final: null, error: message, loop: false };
    }

    const location = headerValue(page, "location");
    let resolvedLocation: string | null = null;
    if (location !== null && REDIRECT_STATUSES.has(page.status)) {
      try {
        const target = new URL(location, current);
        target.hash = "";
        resolvedLocation = target.toString();
      } catch {
        resolvedLocation = null;
      }
    }

    hops.push({
      url: current,
      status: page.status,
      location: resolvedLocation,
      ttfbMs: page.ttfbMs,
    });

    if (location !== null && resolvedLocation === null && REDIRECT_STATUSES.has(page.status)) {
      return { hops, final: page, error: `некорректный Location: ${location}`, loop: false };
    }

    const isRedirect = resolvedLocation !== null && options.followRedirects;
    // followRedirects=false: редирект остаётся результатом, цепочка не идёт дальше.
    if (!isRedirect || resolvedLocation === null) {
      return { hops, final: page, error: null, loop: false };
    }
    if (seen.has(resolvedLocation)) return { hops, final: page, error: null, loop: true };
    if (hops.length >= options.maxRedirectHops) {
      return {
        hops,
        final: page,
        error: `цепочка редиректов длиннее ${options.maxRedirectHops}`,
        loop: false,
      };
    }

    seen.add(resolvedLocation);
    current = resolvedLocation;
  }
}

function tlsIssues(tls: TlsInfo, daysRemaining: number | null, warnDays: number): string[] {
  const issues: string[] = [];
  if (tls.authorized === false) {
    issues.push(`сертификат не прошёл проверку: ${tls.authorizationError ?? "unknown"}`);
  }
  if (daysRemaining !== null) {
    if (daysRemaining < 0) issues.push(`сертификат просрочен (${Math.abs(daysRemaining)} дн. назад)`);
    else if (daysRemaining <= warnDays) issues.push(`сертификат истекает через ${daysRemaining} дн.`);
  }
  return issues;
}

function daysLeft(tls: TlsInfo): number | null {
  if (typeof tls.daysRemaining === "number") return tls.daysRemaining;
  if (!tls.validTo) return null;
  const end = new Date(tls.validTo);
  if (Number.isNaN(end.getTime())) return null;
  return Math.floor((end.getTime() - Date.now()) / 86_400_000);
}

function buildTlsCheck(tls: TlsInfo, warnDays: number): TlsCheck {
  const remaining = daysLeft(tls);
  return {
    authorized: tls.authorized,
    authorizationError: tls.authorizationError,
    validFrom: tls.validFrom,
    validTo: tls.validTo,
    daysRemaining: remaining,
    subject: tls.subject,
    issuer: tls.issuer,
    protocol: tls.protocol,
    issues: tlsIssues(tls, remaining, warnDays),
  };
}

function securityChecks(page: FetchResult): SecurityHeaderCheck[] {
  return SECURITY_HEADERS.map((name) => {
    const value = headerValue(page, name);
    return { name, present: value !== null, value };
  });
}

export interface RowOptions {
  followRedirects: boolean;
  checkSsl: boolean;
  checkHeaders: boolean;
  ttfbWarnMs: number;
  tlsExpiryWarnDays: number;
}

export function rowFromChain(
  url: string,
  chain: ChainResult,
  options: RowOptions,
): TechCheckRow {
  const final = chain.final;
  const lastHop = chain.hops[chain.hops.length - 1];
  const finalUrl = final?.finalUrl ?? lastHop?.url ?? null;
  const https = finalUrl !== null && finalUrl.startsWith("https://");
  const issues: string[] = [];

  if (chain.loop) issues.push("redirect-цикл: цель повторяет уже пройденный URL");
  if (chain.error && !chain.loop) issues.push(chain.error);

  const status = final?.status ?? lastHop?.status ?? null;
  if (status !== null && status >= 400) issues.push(`Код ответа ${status}`);
  if (finalUrl !== null && !https) issues.push("HTTP без HTTPS");
  if (chain.hops.length - 1 > 2) {
    issues.push(`длинная redirect-цепочка: ${chain.hops.length - 1} переходов`);
  }

  const ttfbMs = final?.ttfbMs ?? lastHop?.ttfbMs ?? null;
  if (ttfbMs !== null && ttfbMs > options.ttfbWarnMs) {
    issues.push(`медленный TTFB: ${ttfbMs} мс (> ${options.ttfbWarnMs})`);
  }

  let tls: TlsCheck | null = null;
  if (options.checkSsl && https) {
    if (final?.tls) {
      tls = buildTlsCheck(final.tls, options.tlsExpiryWarnDays);
      issues.push(...tls.issues);
    } else {
      issues.push("TLS: транспорт не отдал данные сертификата");
    }
  }

  const securityHeaders = options.checkHeaders && final ? securityChecks(final) : null;

  return {
    url,
    finalUrl,
    status,
    ok: status !== null && status < 400 && chain.error === null && !chain.loop,
    https,
    ttfbMs,
    chainTtfbMs: chain.hops.length > 0 ? chain.hops.reduce((sum, hop) => sum + hop.ttfbMs, 0) : null,
    bytes: final?.bytes ?? null,
    contentType: final?.contentType ?? null,
    redirects: chain.hops,
    redirectCount: Math.max(0, chain.hops.length - 1),
    tls,
    securityHeaders,
    issues,
    error: chain.error,
  };
}

export function summarize(rows: readonly TechCheckRow[]): TechChecksSummary {
  const missingHeaders: Record<string, number> = {};
  const ttfbValues: number[] = [];
  let statusOk = 0;
  let statusError = 0;
  let https = 0;
  let http = 0;
  let redirected = 0;
  let redirectsTotal = 0;
  let loops = 0;
  let tlsIssues = 0;
  let slow = 0;

  for (const row of rows) {
    if (row.status !== null && row.status < 400 && row.error === null) statusOk += 1;
    if (row.status !== null && row.status >= 400) statusError += 1;
    if (row.https) https += 1;
    else if (row.finalUrl !== null) http += 1;
    if (row.redirectCount > 0) redirected += 1;
    redirectsTotal += row.redirectCount;
    if (row.issues.some((issue) => issue.startsWith("redirect-цикл"))) loops += 1;
    if (row.tls && row.tls.issues.length > 0) tlsIssues += 1;
    if (row.ttfbMs !== null) {
      ttfbValues.push(row.ttfbMs);
      if (row.issues.some((issue) => issue.startsWith("медленный TTFB"))) slow += 1;
    }
    for (const header of row.securityHeaders ?? []) {
      if (!header.present) missingHeaders[header.name] = (missingHeaders[header.name] ?? 0) + 1;
    }
  }

  const averageTtfbMs =
    ttfbValues.length > 0
      ? Math.round(ttfbValues.reduce((sum, value) => sum + value, 0) / ttfbValues.length)
      : null;

  return {
    statusOk,
    statusError,
    https,
    http,
    redirected,
    redirectsTotal,
    loops,
    tlsIssues,
    slow,
    missingHeaders,
    averageTtfbMs,
    maxTtfbMs: ttfbValues.length > 0 ? Math.max(...ttfbValues) : null,
  };
}

export async function auditTechChecks(
  input: TechChecksInput,
  deps: TechChecksDeps,
): Promise<TechChecksReport> {
  const urls = uniqueUrls(input.urls, deps.maxUrls ?? DEFAULT_MAX_URLS);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_BYTES;
  const maxRedirectHops = deps.maxRedirectHops ?? TECH_CHECK_LIMITS.maxRedirectHops;
  const ttfbWarnMs = input.thresholds.ttfbWarnMs ?? TECH_CHECK_LIMITS.ttfbWarnMs;
  const tlsExpiryWarnDays = input.thresholds.tlsWarningDays ?? TECH_CHECK_LIMITS.tlsExpiryWarnDays;

  const rowOptions: RowOptions = {
    followRedirects: input.followRedirects,
    checkSsl: input.checkSsl,
    checkHeaders: input.checkHeaders,
    ttfbWarnMs,
    tlsExpiryWarnDays,
  };

  const rows = await mapWithConcurrency(urls, MAX_CONCURRENCY, async (url) => {
    const chain = await followChain(deps.loader, url, {
      timeoutMs,
      maxBytes,
      maxRedirectHops,
      followRedirects: input.followRedirects,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    const row = rowFromChain(url, chain, rowOptions);
    if (!deps.renderLoader) return row;
    const target = row.finalUrl;
    if (!target) {
      return {
        ...row,
        rendered: { status: null, ttfbMs: null, bytes: null, contentType: null, error: "нет finalUrl для рендера" },
      };
    }
    try {
      const rendered = await deps.renderLoader(target, {
        timeoutMs,
        maxBytes,
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
      return {
        ...row,
        rendered: {
          status: rendered.status,
          ttfbMs: rendered.ttfbMs,
          bytes: rendered.bytes,
          contentType: rendered.contentType,
          error: null,
        },
      };
    } catch (error) {
      return {
        ...row,
        rendered: {
          status: null,
          ttfbMs: null,
          bytes: null,
          contentType: null,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  });

  const failed = rows.filter((row) => row.error !== null || row.status === null).length;

  return {
    checkedAt: new Date().toISOString(),
    urlCount: urls.length,
    checked: rows.length - failed,
    failed,
    options: {
      followRedirects: input.followRedirects,
      checkSsl: input.checkSsl,
      checkHeaders: input.checkHeaders,
      maxRedirectHops,
      ttfbWarnMs,
      tlsExpiryWarnDays,
    },
    summary: summarize(rows),
    rows,
  };
}

function payloadFlag(payload: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = payload[key];
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

export interface TechChecksHandlerOptions {
  /** Инъекция загрузчика (тесты): по умолчанию реальный fetch с SSRF. */
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  maxUrls?: number;
  /** Фабрика рендер-транспорта для browser-lane (инъекция в тестах). */
  renderTransportFactory?: RenderTransportFactory;
  resolveHost?: ResolveHost;
}

/**
 * Обработчик kind `checks`: payload с `urls` — это tech_checks (F-T1-12).
 * Доп. аудит-категории (F-T2-16) живут в отдельном kind `extra_audit`.
 */
export function createTechChecksHandler(
  store: DomainStore,
  options: TechChecksHandlerOptions = {},
): JobHandler {
  return {
    id: "tech_checks",
    kinds: ["checks"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      const rendered = ctx.job.lane === "browser";
      const pageLoader = await openPageLoader({
        kind: "tech_checks",
        lane: ctx.job.lane,
        renderJs: payload.renderJs,
        ...(!rendered && options.fetchPageImpl ? { fetchPageImpl: options.fetchPageImpl } : {}),
        ...(options.renderTransportFactory
          ? { renderTransportFactory: options.renderTransportFactory }
          : {}),
        ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
      });
      try {
        const rawUrls = payload.urls;
        const explicitUrls = Array.isArray(rawUrls)
          ? rawUrls.filter((value): value is string => typeof value === "string" && value.length > 0)
          : [];
        // F-T2-14: шаг `checks` в сценарии не знает URL на момент постановки —
        // он проверяет то, что уже собрал краул этого run-а.
        let urls = explicitUrls;
        if (urls.length === 0 && payloadFlag(payload, "fromCrawl", false)) {
          const pages = await store.listCrawlPages(ctx.job.runId);
          urls = pages
            .filter((page) => page.status === null || (page.status >= 200 && page.status < 400))
            .map((page) => page.finalUrl ?? page.url);
        }
        if (urls.length === 0) {
          throw new JobError("validation", "checks: tech_checks требует непустой payload.urls");
        }

        const scoring = await store.getActiveScoringConfig();
        const report = await auditTechChecks(
          {
            urls,
            followRedirects: payloadFlag(payload, "followRedirects", true),
            checkSsl: payloadFlag(payload, "checkSsl", true),
            checkHeaders: payloadFlag(payload, "checkHeaders", true),
            thresholds: scoring?.thresholds ?? {},
          },
          {
            loader: options.fetchPageImpl ?? fetchPage,
            ...(rendered ? { renderLoader: pageLoader.loader } : {}),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(options.maxUrls !== undefined ? { maxUrls: options.maxUrls } : {}),
            signal: ctx.signal,
          },
        );

        await store.updateRunManifest(ctx.job.runId, { techChecks: report });

        ctx.log.info("tech checks finished", {
          urls: report.urlCount,
          checked: report.checked,
          failed: report.failed,
          statusError: report.summary.statusError,
          redirectsTotal: report.summary.redirectsTotal,
          tlsIssues: report.summary.tlsIssues,
          slow: report.summary.slow,
        });

        return { completeness: 1 };
      } finally {
        await pageLoader.close();
      }
    },
  };
}
