import {
  RULES,
  computeSeoScore,
  diffAuditSnapshots,
  type AuditSnapshot,
  extractPageFacts,
  type PageFacts,
  type RuleContext,
  type RuleFinding,
  type SeoScoreConfig,
} from "@seo/core";
import {
  JobError,
  hostOf,
  type ErrorClassCode,
  type Severity,
} from "@seo/shared";
import {
  CrawlAbortedError,
  CrawlFetchError,
  crawlSite,
  type CrawlScopeSpec,
  type FetchResult,
  type Transport,
} from "@seo/crawler";
import type { CrawlLinkRecord } from "@seo/db";
import {
  createPageEvidenceSinkFromDir,
  type PageEvidenceSink,
} from "../evidence/page";
import { createRenderTransport, type RenderTransport } from "../browser/render-transport";
import { buildSiteTree } from "./site-structure";
import { buildAuditSnapshot } from "./audit-snapshot";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * crawl (§11.2): настоящий обход сайта → crawl_pages/crawl_links → правила §17.22
 * → findings → SEO-скор §17.17. Всё в рамках run, идемпотентно по повторной попытке.
 */

const MAX_LINKS_PER_PAGE = 2_000;
const MAX_PAGES_CEILING = 20_000;

export interface CrawlHandlerOptions {
  /** Инъекция транспорта (тесты): по умолчанию node:http(s) с SSRF-пиннингом. */
  transport?: Transport;
  resolveHost?: (hostname: string) => Promise<readonly string[]>;
  internalAllowlist?: readonly string[];
  /**
   * §7.2: приёмник evidence. `null` — не писать (тесты на правила/структуру),
   * по умолчанию CAS в `EVIDENCE_DIR` и запись в `evidence_objects`.
   */
  evidence?: PageEvidenceSink | null;
  /** F-T1-14: фабрика браузерного транспорта для browser-lane (инъекция в тестах). */
  renderTransportFactory?: () => Promise<RenderTransport>;
}

function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function payloadLimit(payload: Record<string, unknown>): number {
  const raw = payload.limit;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 1) {
    throw new JobError("validation", "crawl: payload.limit должен быть положительным числом");
  }
  return Math.min(MAX_PAGES_CEILING, Math.floor(value));
}

function folderOf(rawUrl: string): string | undefined {
  try {
    const pathname = new URL(rawUrl).pathname;
    const lastSlash = pathname.lastIndexOf("/");
    return lastSlash > 0 ? pathname.slice(0, lastSlash) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Scope обхода из payload (§18.6): domain (по умолчанию), subdomain, folder.
 * `url_list` для структуры сайта не используется — обход списка делает другой шаг.
 */
export function crawlScopeFor(
  payload: Record<string, unknown>,
  startUrl: string,
): CrawlScopeSpec {
  const scope = payloadString(payload, "scope");
  const includeSubdomains = payload.includeSubdomains === true;

  if (scope === "subdomain") {
    return { kind: "subdomain", startUrl };
  }
  if (scope === "folder") {
    const folderPath = payloadString(payload, "folderPath") ?? folderOf(startUrl);
    return {
      kind: "folder",
      startUrl,
      includeSubdomains,
      ...(folderPath ? { folderPath } : {}),
    };
  }
  return { kind: "domain", startUrl, includeSubdomains };
}

export function isHtmlPage(page: FetchResult): boolean {
  if (page.truncated) return false;
  if (!page.contentType) return true;
  const type = page.contentType.toLowerCase();
  return type.includes("text/html") || type.includes("application/xhtml+xml");
}

export function pageFacts(page: FetchResult): PageFacts {
  const facts = extractPageFacts(page.body, page.url, {
    ttfbMs: page.ttfbMs,
    contentType: page.contentType,
  });
  facts.status = page.status;
  facts.finalUrl = page.finalUrl;
  facts.htmlBytes = page.bytes;
  return facts;
}

/** Ссылки страницы → crawl_links: только http(s), без fragment, с флагом internal. */
export function pageLinks(facts: PageFacts, pageUrl: string): CrawlLinkRecord[] {
  const pageHost = hostOf(pageUrl);
  const seen = new Set<string>();
  const result: CrawlLinkRecord[] = [];
  for (const link of facts.links) {
    if (result.length >= MAX_LINKS_PER_PAGE) break;
    if (!link.href) continue;
    let url: URL;
    try {
      url = new URL(link.href, facts.finalUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    url.hash = "";
    const dst = url.toString();
    const key = `${dst}\u0000${link.rel ?? ""}\u0000${link.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dstHost = hostOf(dst);
    result.push({
      src: pageUrl,
      dst,
      anchor: link.text.length > 0 ? link.text.slice(0, 500) : null,
      rel: link.rel,
      internal: dstHost !== null && dstHost === pageHost,
    });
  }
  return result;
}

function parseSeverityWeights(value: unknown): Record<Severity, number> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const critical = record.critical;
  const warning = record.warning;
  const info = record.info;
  if (typeof critical !== "number" || typeof warning !== "number" || typeof info !== "number") {
    return undefined;
  }
  return { critical, warning, info };
}

export function scoreConfig(
  penalties: Record<string, unknown> | undefined,
): SeoScoreConfig | undefined {
  if (!penalties) return undefined;
  const config: SeoScoreConfig = {};
  const weights = parseSeverityWeights(penalties.severityWeights);
  if (weights) config.severityWeights = weights;
  const target = penalties.targetCoverageDefault;
  if (typeof target === "number") config.targetCoverageDefault = target;
  return Object.keys(config).length > 0 ? config : undefined;
}

function errorClassFor(error: unknown): ErrorClassCode {
  if (error instanceof CrawlFetchError) {
    switch (error.kind) {
      case "ssrf":
        return "no_rights";
      case "timeout":
        return "timeout";
      case "invalid_url":
        return "validation";
      default:
        return "network_error";
    }
  }
  return "network_error";
}

export function toFindingRecords(
  findings: readonly RuleFinding[],
  evidenceByUrl?: ReadonlyMap<string, string>,
): Array<{
  ruleId: string;
  severity: RuleFinding["severity"];
  url: string;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}> {
  return findings.map((finding) => {
    const evidenceRef = evidenceByUrl?.get(finding.url);
    return {
      ruleId: finding.ruleId,
      severity: finding.severity,
      url: finding.url,
      evidenceRefs: evidenceRef ? [evidenceRef] : [],
      data: { ...finding.data, message: finding.message },
    };
  });
}

function evidenceSinkFor(
  handlerOptions: CrawlHandlerOptions,
  store: DomainStore,
  env: { EVIDENCE_DIR: string },
): PageEvidenceSink | null {
  if (handlerOptions.evidence === null) return null;
  if (handlerOptions.evidence) return handlerOptions.evidence;
  return createPageEvidenceSinkFromDir({ evidenceDir: env.EVIDENCE_DIR, recorder: store });
}

export function createCrawlHandler(
  store: DomainStore,
  handlerOptions: CrawlHandlerOptions = {},
): JobHandler {
  return {
    id: "crawl",
    kinds: ["crawl"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job } = ctx;

      const rendered = job.lane === "browser";
      if (rendered && job.payload.renderJs !== true) {
        // browser-lane без запроса рендера — ошибка постановки/конфигурации.
        throw new JobError(
          "engine_unavailable",
          "crawl: browser-lane доступен только с renderJs=true (§28.28)",
        );
      }
      if (!rendered && job.payload.renderJs === true) {
        throw new JobError(
          "validation",
          "crawl: renderJs=true требует browser-lane; проверьте laneContext",
        );
      }
      const renderTransport = rendered
        ? await (handlerOptions.renderTransportFactory ?? createRenderTransport)()
        : null;
      try {
        return await runCrawl(ctx, store, handlerOptions, renderTransport, rendered);
      } finally {
        await renderTransport?.close().catch(() => undefined);
      }
    },
  };
}

async function runCrawl(
  ctx: JobContext,
  store: DomainStore,
  handlerOptions: CrawlHandlerOptions,
  renderTransport: RenderTransport | null,
  rendered: boolean,
): Promise<HandlerResult> {
  {
    const { job, log, env } = ctx;
      const url = payloadString(job.payload, "url");
      if (!url) throw new JobError("validation", "crawl: payload.url обязателен");
      const limit = payloadLimit(job.payload);
      const scope = crawlScopeFor(job.payload, url);
      const siteStructureMode = payloadString(job.payload, "mode") === "site_structure";

      const run = await ctx.queue.getRun(job.runId);
      if (!run) throw new JobError("validation", `run ${job.runId} not found`);
      if (run.status === "cancelled" || run.status === "failed") {
        throw new JobError("cancelled", `run ${job.runId} is ${run.status}`);
      }

      const ruleIds = RULES.map((rule) => rule.id);
      await store.clearCrawlResults(job.runId, ruleIds);

      const scoring = await store.getActiveScoringConfig();
      const thresholds: Readonly<Record<string, number>> = scoring?.thresholds ?? {};
      const scoringVersion = scoring?.version ?? "1.0.0";
      const ruleContext: RuleContext = { crawlablePages: 1, thresholds };

      const findings: RuleFinding[] = [];
      const evidenceByUrl = new Map<string, string>();
      const evidenceSink = evidenceSinkFor(handlerOptions, store, env);
      let evidenceFailures = 0;
      let htmlPages = 0;
      let storedLinks = 0;
      let firstError: unknown = null;

      let summary;
      try {
        summary = await crawlSite(
          scope,
          {
            limit,
            maxDepth: env.CRAWL_MAX_DEPTH,
            userAgent: env.CRAWL_USER_AGENT,
            timeoutMs: env.CRAWL_TIMEOUT_MS,
            maxBytes: env.CRAWL_MAX_BYTES,
            signal: ctx.signal,
            transport: renderTransport ?? handlerOptions.transport,
            robotsTransport: handlerOptions.transport,
            resolveHost: handlerOptions.resolveHost,
            internalAllowlist: handlerOptions.internalAllowlist,
            onError: (_url, error) => {
              firstError ??= error;
            },
            onPage: async (page) => {
              if (ctx.signal.aborted) throw new CrawlAbortedError(page.url);

              const html = isHtmlPage(page);
              const facts = html ? pageFacts(page) : null;
              if (facts) htmlPages += 1;

              // §7.2: evidence пишется до строки crawl_pages — иначе при сбое записи
              // страница осталась бы со ссылкой в никуда.
              let evidenceRef: string | null = null;
              if (evidenceSink) {
                try {
                  const object = await evidenceSink.record(page);
                  evidenceRef = object?.sha256 ?? null;
                } catch (error) {
                  evidenceFailures += 1;
                  ctx.log.warn("evidence write failed", {
                    url: page.url,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
              if (evidenceRef) {
                evidenceByUrl.set(page.url, evidenceRef);
                evidenceByUrl.set(page.finalUrl, evidenceRef);
              }

              const checkedRuleIds: string[] = [];
              if (facts) {
                const invalidJsonLd = facts.schemaTypes.includes("__invalid_jsonld__");
                for (const rule of RULES) {
                  findings.push(...rule.evaluate(facts, ruleContext));
                  // Если проверять было нечего, отсутствие находки не доказывает исправление.
                  if (rule.id === "title_length" && !facts.title) continue;
                  if (rule.id === "description_length" && !facts.description) continue;
                  if (rule.id === "schema_invalid_jsonld" && !facts.jsonLdChecks?.syntax) continue;
                  if (rule.id === "schema_missing_properties" && (!facts.jsonLdChecks?.requiredProperties || invalidJsonLd)) continue;
                  if (rule.id === "schema_missing" && invalidJsonLd && facts.schemaTypes.length === 1) continue;
                  checkedRuleIds.push(rule.id);
                }
              }

              await store.insertCrawlPage(job.runId, {
                url: page.url,
                finalUrl: page.finalUrl,
                status: page.status,
                depth: page.depth,
                rendered,
                evidenceRef,
                meta: {
                  contentType: page.contentType,
                  charset: page.charset,
                  bytes: page.bytes,
                  truncated: page.truncated,
                  ttfbMs: page.ttfbMs,
                  redirects: page.redirects,
                  ...(facts
                    ? {
                        checkedRuleIds,
                        title: facts.title,
                        description: facts.description,
                        descriptionChars: facts.description?.length ?? 0,
                        wordCount: facts.wordCount,
                        h1Count: facts.h1.length,
                        h2Count: facts.h2.length,
                        canonical: facts.canonical,
                        metaRobots: facts.metaRobots,
                        schemaTypes: facts.schemaTypes,
                      }
                    : {}),
                },
              });

              if (!facts) return;

              storedLinks += await store.insertCrawlLinks(
                job.runId,
                pageLinks(facts, page.url),
              );
            },
          },
        );
      } catch (error) {
        if (error instanceof CrawlAbortedError || ctx.signal.aborted) {
          throw new JobError("cancelled", `crawl aborted for ${url}`);
        }
        throw error;
      }

      if (summary.pages.length === 0) {
        if (summary.blockedByRobots.length > 0) {
          throw new JobError("no_rights", `robots.txt запрещает обход ${url}`);
        }
        const message =
          firstError instanceof Error ? firstError.message : (summary.errors[0]?.message ?? "no pages fetched");
        throw new JobError(errorClassFor(firstError), `crawl: ${message}`);
      }

      await store.replaceFindings(job.runId, ruleIds, toFindingRecords(findings, evidenceByUrl));

      const score = computeSeoScore({
        crawlablePages: htmlPages > 0 ? htmlPages : summary.pages.length,
        findings,
        rules: RULES,
        config: scoreConfig(scoring?.penalties),
      });

      await store.replaceScore(job.runId, {
        kind: "seo",
        scope: "site",
        value: score.value,
        breakdown: score.breakdown as unknown as Record<string, unknown>,
        scoringVersion,
      });

      if (siteStructureMode) {
        const rows = await store.listCrawlPages(job.runId);
        const structure = buildSiteTree(
          rows.map((row) => ({
            url: row.url,
            finalUrl: row.finalUrl,
            status: row.status,
          })),
        );
        await store.updateRunManifest(job.runId, { siteStructure: structure });
        log.info("site structure built", {
          origin: structure.origin,
          folders: structure.folderCount,
          maxDepth: structure.maxDepth,
          urls: structure.urlCount,
        });
      }

      if (run.projectId) {
        const pages = await store.listCrawlPages(job.runId);
        const auditFindings = await store.listFindings(job.runId);
        const snapshot = buildAuditSnapshot({
          capturedAt: new Date().toISOString(),
          pages,
          findings: auditFindings,
        });
        const snapshots = await store.listAuditSnapshots(run.projectId, 10);
        const previous = snapshots.find((entry) => entry.runId !== job.runId)?.data as AuditSnapshot | undefined ?? null;
        if (!snapshots.some((entry) => entry.runId === job.runId)) {
          await store.saveAuditSnapshot({ runId: job.runId, projectId: run.projectId, data: { ...snapshot } });
        }
        const auditDiff = diffAuditSnapshots(previous, snapshot);
        await store.updateRunManifest(job.runId, { auditDiff });
      }

      log.info("crawl finished", {
        pages: summary.pages.length,
        htmlPages,
        links: storedLinks,
        findings: findings.length,
        evidence: evidenceByUrl.size,
        evidenceFailures,
        score: score.value,
        errors: summary.errors.length,
        blockedByRobots: summary.blockedByRobots.length,
        limitReached: summary.limitReached,
      });

      return { completeness: 1 };
  }
}
