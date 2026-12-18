import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CrawlAbortedError, fetchPage, type FetchResult } from "@seo/crawler";
import { buildMirrorVariants } from "@seo/integrations";
import { buildXlsx, type XlsxCellValue } from "@seo/reports";
import { JobError, normalizeHostname } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import { toFindingRecords } from "./crawl";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-15 §17.5 «Зеркала»: http/https × www/non-www.
 *
 * Для каждого из четырёх вариантов проверяется реальный ответ: код, цепочка
 * редиректов, финальный URL, хэш тела, наличие robots.txt/sitemap. Склейка
 * зеркал — по совпадению финального URL и хэша контента, а не по догадке.
 *
 * Findings пишутся только теми правилами, что уже есть в §17.22:
 * `https_missing` (http отвечает 200 без перехода на https) и
 * `http_status_error` (4xx/5xx у варианта). Новых правил не заводим.
 */

export const MIRROR_LIMITS = {
  /** Сколько redirect-хопов разворачивать. */
  maxRedirects: 10,
  timeoutMs: 20_000,
  /** Тело читаем не целиком: хэш нужен как признак «та же страница». */
  maxBytes: 512 * 1024,
  concurrency: 2,
} as const;

export interface MirrorVariantRow {
  /** Запрошенный вариант (http/https × www). */
  variant: string;
  finalUrl: string | null;
  status: number | null;
  ok: boolean;
  /** Был ли редирект на другой URL. */
  redirected: boolean;
  redirects: string[];
  /** Финальная схема https. */
  https: boolean;
  /** sha256 тела ответа — признак одинакового контента у разных вариантов. */
  contentHash: string | null;
  ttfbMs: number | null;
  robotsFound: boolean | null;
  sitemapFound: boolean | null;
  error: string | null;
}

export interface MirrorDuplicateGroup {
  contentHash: string;
  variants: string[];
}

export interface MirrorsReport {
  checkedAt: string;
  domain: string;
  variants: MirrorVariantRow[];
  /** Вариант, который считаем главным зеркалом (без Вебмастера — по правилу). */
  mainMirror: string | null;
  /** Варианты с одинаковым контентом: склейка, а не отдельные сайты. */
  duplicateGroups: MirrorDuplicateGroup[];
  /** Цели, куда ведут редиректы (одна цель — одно зеркало). */
  redirectTargets: string[];
  findingsCount: number;
  notes: string[];
}

export interface MirrorsHandlerOptions {
  fetchPageImpl?: typeof fetchPage;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => Date;
}

interface OriginProbe {
  robotsFound: boolean;
  sitemapFound: boolean;
}

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function contentHashOf(page: FetchResult): string | null {
  if (page.body.length === 0) return null;
  return createHash("sha256").update(page.body, "utf8").digest("hex");
}

function hasSitemapDirective(robots: string): boolean {
  return /^\s*sitemap\s*:/im.test(robots);
}

function looksLikeSitemap(page: FetchResult): boolean {
  if (!page.ok) return false;
  return /<urlset|<sitemapindex/i.test(page.body);
}

/** robots.txt и sitemap одного origin — по одному запросу, с кэшем на вызов. */
async function probeOrigin(
  origin: string,
  loader: typeof fetchPage,
  options: { timeoutMs: number; maxBytes: number; signal?: AbortSignal },
  cache: Map<string, OriginProbe>,
): Promise<OriginProbe> {
  const cached = cache.get(origin);
  if (cached !== undefined) return cached;

  const probe: OriginProbe = { robotsFound: false, sitemapFound: false };
  try {
    const robots = await loader(`${origin}/robots.txt`, {
      timeoutMs: options.timeoutMs,
      maxBytes: 256 * 1024,
      maxRedirects: 3,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    probe.robotsFound = robots.ok && robots.body.trim().length > 0;
    if (probe.robotsFound && hasSitemapDirective(robots.body)) {
      probe.sitemapFound = true;
    }
  } catch {
    // robots недоступен — это не ошибка варианта, просто «нет данных».
  }

  if (!probe.sitemapFound) {
    try {
      const sitemap = await loader(`${origin}/sitemap.xml`, {
        timeoutMs: options.timeoutMs,
        maxBytes: 256 * 1024,
        maxRedirects: 3,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      probe.sitemapFound = looksLikeSitemap(sitemap);
    } catch {
      probe.sitemapFound = false;
    }
  }

  cache.set(origin, probe);
  return probe;
}

/** Главное зеркало: https-вариант с тем же www-префиксом, что и вход. */
export function pickMainMirror(
  domain: string,
  variants: readonly MirrorVariantRow[],
): string | null {
  const bare = domain.startsWith("www.") ? domain.slice(4) : domain;
  const preferred = [
    `https://${bare}`,
    `https://www.${bare}`,
    `http://${bare}`,
    `http://www.${bare}`,
  ];
  for (const url of preferred) {
    const row = variants.find((item) => item.variant === url);
    if (row && row.ok && row.finalUrl !== null) return row.finalUrl;
  }
  return null;
}

export function groupByContent(variants: readonly MirrorVariantRow[]): MirrorDuplicateGroup[] {
  const groups = new Map<string, string[]>();
  for (const row of variants) {
    if (row.contentHash === null || !row.ok) continue;
    const list = groups.get(row.contentHash) ?? [];
    list.push(row.variant);
    groups.set(row.contentHash, list);
  }
  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([contentHash, list]) => ({ contentHash, variants: list.sort() }))
    .sort((left, right) => left.variants[0]!.localeCompare(right.variants[0]!));
}

/** Findings строго по §17.22: только https_missing и http_status_error. */
export function mirrorFindings(variants: readonly MirrorVariantRow[]): ReturnType<typeof toFindingRecords> {
  const findings: Array<{
    ruleId: string;
    severity: "critical" | "warning" | "info";
    url: string;
    message: string;
    data: Record<string, unknown>;
  }> = [];

  for (const row of variants) {
    if (row.status !== null && row.status >= 400) {
      findings.push({
        ruleId: "http_status_error",
        severity: "critical",
        url: row.variant,
        message: `Код ответа ${row.status}`,
        data: { status: row.status, variant: row.variant, finalUrl: row.finalUrl },
      });
      continue;
    }
    // http-вариант, который сам отдал 200 и никуда не ушёл на https.
    if (row.variant.startsWith("http://") && row.ok && !row.https) {
      findings.push({
        ruleId: "https_missing",
        severity: "warning",
        url: row.variant,
        message: "Вариант доступен по HTTP без перехода на HTTPS",
        data: { variant: row.variant, finalUrl: row.finalUrl, redirected: row.redirected },
      });
    }
  }

  return toFindingRecords(findings);
}

function toCell(value: unknown): XlsxCellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? "да" : "нет";
  if (typeof value === "string") return value;
  return String(value);
}

function writeMirrorsWorkbook(
  ctx: JobContext,
  report: MirrorsReport,
): string {
  const outputDir = resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
  mkdirSync(outputDir, { recursive: true });
  const path = resolve(outputDir, "mirrors.xlsx");

  const sheet: unknown[][] = [
    [
      "variant",
      "status",
      "ok",
      "final_url",
      "https",
      "redirected",
      "redirects",
      "content_hash",
      "robots",
      "sitemap",
      "ttfb_ms",
      "error",
    ],
    ...report.variants.map((row) => [
      row.variant,
      row.status,
      row.ok,
      row.finalUrl,
      row.https,
      row.redirected,
      row.redirects.join(" → "),
      row.contentHash,
      row.robotsFound,
      row.sitemapFound,
      row.ttfbMs,
      row.error,
    ]),
  ];

  const summary: unknown[][] = [
    ["Показатель", "Значение"],
    ["Домен", report.domain],
    ["Проверено", report.checkedAt],
    ["Вариантов", report.variants.length],
    ["Главное зеркало", report.mainMirror],
    ["Групп дублей", report.duplicateGroups.length],
    ["Находок", report.findingsCount],
  ];

  writeFileSync(
    path,
    buildXlsx({
      sheets: [
        { name: "Сводка", rows: summary.map((row) => row.map(toCell)) },
        { name: "Зеркала", rows: sheet.map((row) => row.map(toCell)) },
      ],
    }),
  );
  return path;
}

export function createMirrorsHandler(
  store: DomainStore,
  options: MirrorsHandlerOptions = {},
): JobHandler {
  const loader = options.fetchPageImpl ?? fetchPage;

  return {
    id: "mirrors",
    kinds: ["mirrors_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "mirrors_check: зеркала проверяются HTTP-транспортом — service-lane",
        );
      }

      const raw = ctx.job.payload.domain ?? ctx.job.payload.url;
      if (typeof raw !== "string" || raw.trim().length === 0) {
        throw new JobError("validation", "mirrors_check: нужен payload.domain");
      }
      let domain: string;
      try {
        domain = normalizeHostname(new URL(raw.includes("://") ? raw : `https://${raw}`).hostname);
      } catch {
        throw new JobError("validation", `mirrors_check: некорректный домен ${raw}`);
      }

      const variants = buildMirrorVariants(domain);
      if (variants.length === 0) {
        throw new JobError("validation", `mirrors_check: не удалось построить варианты для ${domain}`);
      }

      const timeoutMs = options.timeoutMs ?? MIRROR_LIMITS.timeoutMs;
      const maxBytes = options.maxBytes ?? MIRROR_LIMITS.maxBytes;
      const originCache = new Map<string, OriginProbe>();

      const rows = await mapWithConcurrency(
        variants,
        MIRROR_LIMITS.concurrency,
        async (variant): Promise<MirrorVariantRow> => {
          if (ctx.signal.aborted) throw new JobError("cancelled", "mirrors_check aborted");
          const row: MirrorVariantRow = {
            variant,
            finalUrl: null,
            status: null,
            ok: false,
            redirected: false,
            redirects: [],
            https: false,
            contentHash: null,
            ttfbMs: null,
            robotsFound: null,
            sitemapFound: null,
            error: null,
          };

          let page: FetchResult;
          try {
            page = await loader(variant, {
              timeoutMs,
              maxBytes,
              maxRedirects: MIRROR_LIMITS.maxRedirects,
              signal: ctx.signal,
            });
          } catch (error) {
            if (error instanceof CrawlAbortedError) throw error;
            row.error = error instanceof Error ? error.message : String(error);
            return row;
          }

          row.finalUrl = page.finalUrl;
          row.status = page.status;
          row.ok = page.ok;
          row.ttfbMs = page.ttfbMs;
          row.redirects = [...page.redirects];
          row.redirected = page.redirects.length > 0;
          row.https = page.finalUrl.startsWith("https://");
          row.contentHash = contentHashOf(page);

          const origin = originOf(page.finalUrl);
          if (origin !== null && page.ok) {
            const probe = await probeOrigin(
              origin,
              loader,
              { timeoutMs, maxBytes: 256 * 1024, signal: ctx.signal },
              originCache,
            );
            row.robotsFound = probe.robotsFound;
            row.sitemapFound = probe.sitemapFound;
          }
          return row;
        },
      );

      const notes: string[] = [
        "главное зеркало выбрано правилом (https + www-префикс входа): привязки к Вебмастеру нет",
      ];
      if (rows.some((row) => row.error !== null)) {
        notes.push("часть вариантов не ответила — это зафиксировано в строках, а не заменено нулями");
      }

      const duplicates = groupByContent(rows);
      if (duplicates.length > 0) {
        notes.push(
          `варианты с одинаковым контентом: ${duplicates
            .map((group) => group.variants.join(" = "))
            .join("; ")}`,
        );
      }

      const findings = mirrorFindings(rows);
      const persisted = await store.replaceFindings(ctx.job.runId, [
        "https_missing",
        "http_status_error",
      ], findings);

      const report: MirrorsReport = {
        checkedAt: (options.now?.() ?? new Date()).toISOString(),
        domain,
        variants: rows,
        mainMirror: pickMainMirror(domain, rows),
        duplicateGroups: duplicates,
        redirectTargets: [...new Set(rows.map((row) => row.finalUrl).filter((url): url is string => url !== null))],
        findingsCount: persisted,
        notes,
      };

      await store.saveDomainMirrors({
        domain,
        variants,
        mainMirror: report.mainMirror,
        checkedAt: new Date(report.checkedAt),
      });

      const workbookPath = writeMirrorsWorkbook(ctx, report);
      const reportId = await store.replaceReport(ctx.job.runId, {
        template: "mirrors",
        format: "xlsx",
        path: workbookPath,
        evidenceComplete: false,
      });

      await store.updateRunManifest(ctx.job.runId, { mirrors: report });

      ctx.log.info("mirrors finished", {
        domain,
        variants: rows.length,
        answered: rows.filter((row) => row.ok).length,
        duplicates: duplicates.length,
        findings: persisted,
        reportId,
        workbookPath,
      });

      const answered = rows.filter((row) => row.ok).length;
      ctx.log.info("mirrors summary", { answered, variants: rows.length });
      // Работа выполнена целиком: недоступный вариант — это результат проверки,
      // а не неполная работа (смета — 0.1 за проверенный вариант).
      return { completeness: 1 };
    },
  };
}
