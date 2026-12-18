import { lookup as dnsLookup } from "node:dns/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { lookupSubdomains, type FetchLike } from "@seo/integrations";
import { buildXlsx, type XlsxCellValue } from "@seo/reports";
import { JobError, normalizeHostname } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-15 §17.6 «Поддомены»: crt.sh (Certificate Transparency) → дедуп →
 * DNS-проверка. Брутфорса нет — берём только имена, которые реально светились
 * в сертификатах.
 *
 * Честность: если crt.sh недоступен, шаг падает с `source_unavailable`, а не
 * рапортует «поддоменов нет». Индексация (`indexed`) остаётся `null`: проверка
 * требует SERP-выдачи, которой без облачных ключей нет.
 */

export const SUBDOMAIN_LIMITS = {
  /** Сколько имён проверять за прогон по умолчанию (и столько же в смете). */
  maxChecks: 100,
  /** Жёсткий потолок: столько же разрешает схема инструмента. */
  maxChecksHardLimit: 1_000,
  concurrency: 5,
  dnsTimeoutMs: 5_000,
} as const;

export interface SubdomainRowReport {
  subdomain: string;
  resolved: boolean;
  /** Адрес, который вернул DNS; null — не разрешился. */
  address: string | null;
  source: string;
  indexed: null;
  error: string | null;
}

export interface SubdomainsReport {
  checkedAt: string;
  domain: string;
  source: string;
  found: number;
  checked: number;
  resolved: number;
  truncated: boolean;
  rows: SubdomainRowReport[];
  notes: string[];
}

export interface SubdomainsHandlerOptions {
  fetchImpl?: FetchLike;
  endpoint?: string;
  /** Таймаут запроса к crt.sh (по умолчанию `CT_TIMEOUT_MS`). */
  timeoutMs?: number;
  /** Резолвер DNS (в тестах подменяется, чтобы не ходить в сеть). */
  resolveHost?: (hostname: string) => Promise<string | null>;
  maxChecks?: number;
  now?: () => Date;
}

async function defaultResolve(hostname: string): Promise<string | null> {
  try {
    const result = await dnsLookup(hostname);
    return result.address;
  } catch {
    return null;
  }
}

/** Лимит из payload: смета и работа должны считаться по одному числу. */
function payloadLimit(raw: unknown): number | null {
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.trunc(value);
}

function clampMaxChecks(value: number): number {
  if (!Number.isFinite(value) || value < 1) return SUBDOMAIN_LIMITS.maxChecks;
  return Math.min(Math.trunc(value), SUBDOMAIN_LIMITS.maxChecksHardLimit);
}

function toCell(value: unknown): XlsxCellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? "да" : "нет";
  if (typeof value === "string") return value;
  return String(value);
}

function writeSubdomainsWorkbook(ctx: JobContext, report: SubdomainsReport): string {
  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });
  const path = resolve(outputDir, "subdomains.xlsx");

  const summary: unknown[][] = [
    ["Показатель", "Значение"],
    ["Домен", report.domain],
    ["Источник", report.source],
    ["Проверено", report.checkedAt],
    ["Найдено в CT", report.found],
    ["Проверено DNS", report.checked],
    ["Разрешилось", report.resolved],
    ["Обрезано лимитом", report.truncated],
    ["Индексация", "н/д (нет SERP-доступа)"],
  ];

  const rows: unknown[][] = [
    ["subdomain", "resolved", "address", "source", "indexed", "error"],
    ...report.rows.map((row) => [
      row.subdomain,
      row.resolved,
      row.address,
      row.source,
      row.indexed,
      row.error,
    ]),
  ];

  writeFileSync(
    path,
    buildXlsx({
      sheets: [
        { name: "Сводка", rows: summary.map((row) => row.map(toCell)) },
        { name: "Поддомены", rows: rows.map((row) => row.map(toCell)) },
      ],
    }),
  );
  return path;
}

export function createSubdomainsHandler(
  store: DomainStore,
  options: SubdomainsHandlerOptions = {},
): JobHandler {
  const resolveHost = options.resolveHost ?? defaultResolve;

  return {
    id: "subdomains",
    kinds: ["subdomains_enum"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "subdomains_enum: CT-логи и DNS не требуют браузера — service-lane",
        );
      }

      const raw = ctx.job.payload.domain ?? ctx.job.payload.url;
      if (typeof raw !== "string" || raw.trim().length === 0) {
        throw new JobError("validation", "subdomains_enum: нужен payload.domain");
      }
      let domain: string;
      try {
        domain = normalizeHostname(new URL(raw.includes("://") ? raw : `https://${raw}`).hostname);
      } catch {
        throw new JobError("validation", `subdomains_enum: некорректный домен ${raw}`);
      }

      const maxChecks = clampMaxChecks(
        options.maxChecks ??
          payloadLimit(ctx.job.payload.maxSubdomains) ??
          SUBDOMAIN_LIMITS.maxChecks,
      );
      const lookup = await lookupSubdomains(domain, {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.endpoint ? { endpoint: options.endpoint } : {}),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      if (!lookup.ok) {
        // Источник недоступен — это не «поддоменов нет».
        throw new JobError(
          "source_unavailable",
          `subdomains_enum: crt.sh недоступен (${lookup.error})`,
        );
      }

      const candidates = lookup.subdomains.slice(0, maxChecks);
      const rows = await mapWithConcurrency(
        candidates,
        SUBDOMAIN_LIMITS.concurrency,
        async (subdomain): Promise<SubdomainRowReport> => {
          if (ctx.signal.aborted) throw new JobError("cancelled", "subdomains_enum aborted");
          const address = await resolveHost(subdomain);
          return {
            subdomain,
            resolved: address !== null,
            address,
            source: "crt.sh",
            indexed: null,
            error: null,
          };
        },
      );

      const notes: string[] = [
        "индексация поддоменов не проверялась: нужен SERP-доступ, значения остаются н/д",
      ];
      if (lookup.truncated || lookup.subdomains.length > candidates.length) {
        notes.push(
          `проверено ${candidates.length} из ${lookup.subdomains.length} найденных имён (лимит ${maxChecks})`,
        );
      }

      const checkedAt = options.now?.() ?? new Date();
      const report: SubdomainsReport = {
        checkedAt: checkedAt.toISOString(),
        domain,
        source: "crt.sh",
        found: lookup.subdomains.length,
        checked: rows.length,
        resolved: rows.filter((row) => row.resolved).length,
        truncated: lookup.truncated || lookup.subdomains.length > candidates.length,
        rows,
        notes,
      };

      await store.saveSubdomains(
        rows.map((row) => ({
          domain,
          subdomain: row.subdomain,
          source: row.source,
          resolved: row.resolved,
          indexed: null,
          checkedAt,
        })),
      );

      const workbookPath = writeSubdomainsWorkbook(ctx, report);
      const reportId = await store.replaceReport(ctx.job.runId, {
        template: "subdomains",
        format: "xlsx",
        path: workbookPath,
        evidenceComplete: false,
      });

      await store.updateRunManifest(ctx.job.runId, { subdomains: report });

      ctx.log.info("subdomains finished", {
        domain,
        found: report.found,
        checked: report.checked,
        resolved: report.resolved,
        truncated: report.truncated,
        reportId,
        workbookPath,
      });

      // Смета — за проверенные имена; DNS-отказ это результат, а не сбой шага.
      return { completeness: 1 };
    },
  };
}
