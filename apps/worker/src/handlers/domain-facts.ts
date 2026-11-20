import { JobError, normalizeHostname, registrableDomain } from "@seo/shared";
import type { FetchLike } from "@seo/integrations";
import { lookupRdapRegistration, lookupWaybackFirstCapture } from "@seo/integrations";
import { fetchPage } from "@seo/crawler";
import type { DomainFactRecord } from "@seo/db";
import { mapWithConcurrency } from "./concurrency";
import { collectSerpTarget, type SerpHandlerOptions, type SerpTarget } from "./serp-core";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-06 «Быстрый анализ списка сайтов» (§11.10, §5.5).
 *
 * Массовая проверка доменов: SSL по реальному TLS-сокету, дата регистрации по
 * RDAP, первая копия в Wayback, оценка индексации через `site:` и главное зеркало.
 *
 * ИКС остаётся `null` с пояснением: публичного API нет (§11.10), значение
 * «experimental» нельзя выдавать за измеренное. Любой недоступный источник даёт
 * `null` + причину — деградация «н/д», а не выдуманное число.
 */

export const DOMAIN_FACT_LIMITS = {
  /** §F-T2-06: до 500 доменов на прогон. */
  maxDomains: 500,
  /** Параллельные проверки: щадим чужие сайты и публичные API. */
  concurrency: 3,
  /** SERP-оценки индексации — платные, поэтому потолок отдельный. */
  maxSerpQueries: 100,
  /** Зеркала — 2 запроса на домен, поэтому только для первых N. */
  maxMirrorDomains: 100,
  /** Таймаут TLS-пробы. */
  tlsTimeoutMs: 10_000,
} as const;

export type DomainFactCheck = "domain_facts" | "ssl" | "index" | "mirrors";

export interface DomainFactRowReport {
  /** Как домен пришёл на вход (для сверки с исходным списком). */
  input: string;
  /** Registrable domain по PSL; "-" у невалидных строк. */
  domain: string;
  ssl: boolean | null;
  sslDetail: string | null;
  whoisCreated: string | null;
  whoisDetail: string | null;
  firstIndexedHint: string | null;
  waybackDetail: string | null;
  /** ИКС не измеряется: публичного API нет (§11.10). */
  iks: null;
  iksDetail: string;
  indexHint: "found" | "unknown" | null;
  indexDetail: string | null;
  mirror: string | null;
  mirrorDetail: string | null;
  errors: string[];
}

export interface DomainFactsReport {
  checkedAt: string;
  domainCount: number;
  validCount: number;
  /** Строки, где не удалось получить ни одного факта. */
  degraded: number;
  checks: DomainFactCheck[];
  rows: DomainFactRowReport[];
  notes: string[];
  persisted: number;
}

export interface DomainFactsHandlerOptions {
  fetchImpl?: FetchLike;
  rdap?: { endpoint?: string };
  wayback?: { endpoint?: string };
  serp?: SerpHandlerOptions;
  now?: () => Date;
  maxDomains?: number;
  concurrency?: number;
  maxSerpQueries?: number;
  maxMirrorDomains?: number;
  tlsTimeoutMs?: number;
  fetchPageImpl?: typeof fetchPage;
}

export interface PreparedDomains {
  valid: Array<{ input: string; domain: string }>;
  invalid: Array<{ raw: string; reason: string }>;
}

/** Домен из строки: принимает URL, хост с www и просто домен; сводит к PSL-домену. */
export function prepareDomains(raw: unknown, maxDomains: number): PreparedDomains {
  const list = Array.isArray(raw)
    ? raw.filter((value): value is string => typeof value === "string")
    : [];
  const valid: Array<{ input: string; domain: string }> = [];
  const invalid: Array<{ raw: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const value of list) {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      invalid.push({ raw: value, reason: "пустая строка" });
      continue;
    }

    let hostname: string;
    try {
      hostname = trimmed.includes("://")
        ? new URL(trimmed).hostname
        : trimmed.split("/")[0]?.split("?")[0]?.split("#")[0] ?? "";
    } catch {
      invalid.push({ raw: trimmed, reason: "некорректный URL/домен" });
      continue;
    }
    if (hostname.length === 0) {
      invalid.push({ raw: trimmed, reason: "не удалось выделить домен" });
      continue;
    }

    let normalized: string;
    try {
      normalized = normalizeHostname(hostname);
    } catch {
      invalid.push({ raw: trimmed, reason: "некорректный домен" });
      continue;
    }
    const domain = registrableDomain(normalized);
    if (!domain) {
      invalid.push({ raw: trimmed, reason: "PSL не распознал домен" });
      continue;
    }
    if (valid.length >= maxDomains) {
      invalid.push({ raw: trimmed, reason: `лимит ${maxDomains} доменов на прогон` });
      continue;
    }
    if (seen.has(domain)) continue;
    seen.add(domain);
    valid.push({ input: trimmed, domain });
  }

  return { valid, invalid };
}

interface SslOutcome {
  ssl: boolean | null;
  detail: string | null;
  finalUrl: string | null;
}

async function probeHttps(
  host: string,
  loader: typeof fetchPage,
  timeoutMs: number,
  followRedirects: boolean,
): Promise<{ outcome: SslOutcome; error: string | null }> {
  try {
    const result = await loader(`https://${host}/`, {
      timeoutMs,
      maxBytes: 1024,
      ...(followRedirects ? {} : { maxRedirects: 0 }),
    });
    const tls = result.tls;
    if (!tls) {
      const overHttps = result.finalUrl.startsWith("https:");
      return {
        outcome: {
          ssl: null,
          detail: overHttps
            ? "TLS-метаданные не получены (сертификат недоступен)"
            : "сайт отвечает по http — TLS нет",
          finalUrl: result.finalUrl,
        },
        error: null,
      };
    }
    const ssl = tls.authorized === true;
    const detail = ssl
      ? [tls.protocol, tls.issuer, tls.validTo].filter(Boolean).join(", ") || null
      : `сертификат не прошёл проверку: ${tls.authorizationError ?? "причина не сообщена"}`;
    return { outcome: { ssl, detail, finalUrl: result.finalUrl }, error: null };
  } catch (error) {
    return {
      outcome: { ssl: null, detail: null, finalUrl: null },
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function toDateOrNull(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

interface RowContext {
  ctx: JobContext;
  store: DomainStore;
  options: DomainFactsHandlerOptions;
  checks: ReadonlySet<DomainFactCheck>;
  loader: typeof fetchPage;
  indexBudget: { left: number };
  mirrorBudget: { left: number };
}

async function checkOneDomain(
  input: { input: string; domain: string },
  rc: RowContext,
): Promise<DomainFactRowReport> {
  const { domain } = input;
  const row: DomainFactRowReport = {
    input: input.input,
    domain,
    ssl: null,
    sslDetail: null,
    whoisCreated: null,
    whoisDetail: null,
    firstIndexedHint: null,
    waybackDetail: null,
    iks: null,
    iksDetail: "ИКС: публичного API нет (§11.10), значение н/д",
    indexHint: null,
    indexDetail: null,
    mirror: null,
    mirrorDetail: null,
    errors: [],
  };

  const tasks: Array<Promise<void>> = [];

  if (rc.checks.has("ssl")) {
    tasks.push(
      (async () => {
        const { outcome, error } = await probeHttps(
          domain,
          rc.loader,
          rc.options.tlsTimeoutMs ?? DOMAIN_FACT_LIMITS.tlsTimeoutMs,
          false,
        );
        row.ssl = outcome.ssl;
        row.sslDetail = outcome.detail;
        if (error) row.errors.push(`ssl: ${error}`);
      })(),
    );
  }

  if (rc.checks.has("domain_facts")) {
    tasks.push(
      (async () => {
        const rdap = await lookupRdapRegistration(domain, {
          ...(rc.options.fetchImpl ? { fetchImpl: rc.options.fetchImpl } : {}),
          ...(rc.options.rdap?.endpoint ? { endpoint: rc.options.rdap.endpoint } : {}),
        });
        if (rdap.ok) {
          row.whoisCreated = rdap.createdAt;
          row.whoisDetail = rdap.detail;
        } else {
          row.whoisDetail = rdap.error;
          row.errors.push(`rdap: ${rdap.error}`);
        }

        const wayback = await lookupWaybackFirstCapture(domain, {
          ...(rc.options.fetchImpl ? { fetchImpl: rc.options.fetchImpl } : {}),
          ...(rc.options.wayback?.endpoint ? { endpoint: rc.options.wayback.endpoint } : {}),
        });
        if (wayback.ok) {
          row.firstIndexedHint = wayback.firstCapture;
          row.waybackDetail = wayback.detail;
        } else {
          row.waybackDetail = wayback.error;
          row.errors.push(`wayback: ${wayback.error}`);
        }
      })(),
    );
  }

  if (rc.checks.has("index")) {
    if (rc.indexBudget.left <= 0) {
      row.indexHint = "unknown";
      row.indexDetail = "SERP-бюджет прогона исчерпан, домен не проверялся";
    } else {
      rc.indexBudget.left -= 1;
      tasks.push(
        (async () => {
          const target: SerpTarget = {
            query: `site:${domain}`,
            engine: "yandex",
            region: "213",
            device: "desktop",
            depth: 50,
            domain: null,
            projectId: null,
          };
          const report = await collectSerpTarget(rc.ctx, rc.store, target, rc.options.serp ?? {});
          if (report.status === "unavailable") {
            row.indexHint = "unknown";
            row.indexDetail = report.error;
            return;
          }
          const hit = report.organic.some((entry) => {
            const host = entry.domain ?? entry.host;
            return (registrableDomain(host) ?? host) === domain;
          });
          // Найденный URL доказывает индексацию; отсутствие — нет.
          row.indexHint = hit ? "found" : "unknown";
          row.indexDetail = hit
            ? "домен есть в site:-выдаче (оценка)"
            : "в site:-выдаче не найдено; это не доказывает отсутствие в индексе";
        })(),
      );
    }
  }

  if (rc.checks.has("mirrors")) {
    if (rc.mirrorBudget.left <= 0) {
      row.mirrorDetail = "лимит проверки зеркал исчерпан";
    } else {
      rc.mirrorBudget.left -= 1;
      tasks.push(
        (async () => {
          const candidates = [domain, `www.${domain}`];
          const allowed = new Set(candidates);
          const alive: string[] = [];
          for (const candidate of candidates) {
            const { outcome } = await probeHttps(
              candidate,
              rc.loader,
              rc.options.tlsTimeoutMs ?? DOMAIN_FACT_LIMITS.tlsTimeoutMs,
              true,
            );
            if (!outcome.finalUrl) continue;
            const finalHost = normalizeHostname(new URL(outcome.finalUrl).hostname);
            if (allowed.has(finalHost) && !alive.includes(finalHost)) alive.push(finalHost);
          }
          row.mirror = alive[0] ?? null;
          row.mirrorDetail =
            alive.length > 0
              ? `отвечают: ${alive.join(", ")}`
              : "ни один из вариантов (domain, www.domain) не ответил";
        })(),
      );
    }
  }

  await Promise.all(tasks);
  return row;
}

function isDegraded(row: DomainFactRowReport): boolean {
  return (
    row.ssl === null &&
    row.whoisCreated === null &&
    row.firstIndexedHint === null &&
    row.indexHint === null &&
    row.mirror === null
  );
}

function normalizeChecks(raw: unknown): { checks: DomainFactCheck[]; unknown: string[] } {
  const allowed: DomainFactCheck[] = ["domain_facts", "ssl", "index", "mirrors"];
  const list = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
  if (list.length === 0) return { checks: ["domain_facts", "ssl"], unknown: [] };
  const checks: DomainFactCheck[] = [];
  const unknown: string[] = [];
  for (const value of list) {
    if ((allowed as readonly string[]).includes(value)) {
      const check = value as DomainFactCheck;
      if (!checks.includes(check)) checks.push(check);
    } else {
      unknown.push(value);
    }
  }
  return { checks: checks.length > 0 ? checks : ["domain_facts", "ssl"], unknown };
}

export function createDomainFactsHandler(
  store: DomainStore,
  options: DomainFactsHandlerOptions = {},
): JobHandler {
  const loader = options.fetchPageImpl ?? fetchPage;

  return {
    id: "domain_facts",
    kinds: ["domain_fact_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "domain_fact_check: браузерная проверка не реализована — используйте service-lane",
        );
      }

      const maxDomains = options.maxDomains ?? DOMAIN_FACT_LIMITS.maxDomains;
      const prepared = prepareDomains(payload.domains, maxDomains);
      if (prepared.valid.length === 0 && prepared.invalid.length === 0) {
        throw new JobError("validation", "domain_fact_check: нужен непустой payload.domains");
      }

      const { checks, unknown } = normalizeChecks(payload.checks);
      const notes: string[] = [];
      if (unknown.length > 0) {
        notes.push(`неизвестные проверки пропущены: ${unknown.join(", ")}`);
      }
      if (checks.includes("index")) {
        notes.push(
          "index — оценка через site:-выдачу: найденный домен доказывает индексацию, отсутствие — нет",
        );
      }
      notes.push("ИКС не измеряется: публичного API нет (§11.10), в domain_facts остаётся н/д");

      const checkedAt = options.now?.() ?? new Date();
      const rc: RowContext = {
        ctx,
        store,
        options,
        checks: new Set(checks),
        loader,
        indexBudget: { left: options.maxSerpQueries ?? DOMAIN_FACT_LIMITS.maxSerpQueries },
        mirrorBudget: { left: options.maxMirrorDomains ?? DOMAIN_FACT_LIMITS.maxMirrorDomains },
      };

      const rows: DomainFactRowReport[] = prepared.invalid.map((bad) => ({
        input: bad.raw,
        domain: "-",
        ssl: null,
        sslDetail: null,
        whoisCreated: null,
        whoisDetail: null,
        firstIndexedHint: null,
        waybackDetail: null,
        iks: null,
        iksDetail: "ИКС: публичного API нет (§11.10), значение н/д",
        indexHint: null,
        indexDetail: null,
        mirror: null,
        mirrorDetail: null,
        errors: [`validation: ${bad.reason}`],
      }));

      const checked = await mapWithConcurrency(
        prepared.valid,
        options.concurrency ?? DOMAIN_FACT_LIMITS.concurrency,
        async (item) => {
          if (ctx.signal.aborted) throw new JobError("cancelled", "domain_fact_check aborted");
          return checkOneDomain(item, rc);
        },
      );
      rows.push(...checked);

      const records: DomainFactRecord[] = checked.map((row) => ({
        domain: row.domain,
        iks: null,
        ssl: row.ssl,
        whoisCreated: toDateOrNull(row.whoisCreated),
        firstIndexedHint: toDateOrNull(row.firstIndexedHint),
        checkedAt,
      }));
      const persisted = await store.saveDomainFacts(records);

      for (const row of checked) {
        if (row.mirror === null && row.mirrorDetail === null) continue;
        await store.saveDomainMirrors({
          domain: row.domain,
          variants: [row.domain, `www.${row.domain}`],
          mainMirror: row.mirror,
          checkedAt,
        });
      }

      const report: DomainFactsReport = {
        checkedAt: checkedAt.toISOString(),
        domainCount: prepared.valid.length + prepared.invalid.length,
        validCount: prepared.valid.length,
        degraded: checked.filter(isDegraded).length,
        checks,
        rows,
        notes,
        persisted,
      };
      await store.updateRunManifest(ctx.job.runId, { domainFacts: report });
      ctx.log.info("domain facts finished", {
        domains: report.validCount,
        degraded: report.degraded,
        persisted,
      });

      if (report.validCount === 0) return { completeness: 0 };
      return { completeness: (report.validCount - report.degraded) / report.validCount };
    },
  };
}
