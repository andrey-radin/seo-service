import { extractPageFacts } from "@seo/core";
import {
  fetchPage,
  isAllowedByRobots,
  parseRobots,
  robotsUrlFor,
} from "@seo/crawler";
import {
  getLatestPublicationAttemptResponse,
  listContentItems,
  listPublications,
} from "@seo/db";
import { JobError, normalizeText, uuidSchema } from "@seo/shared";
import { z } from "zod";
import { hasNoindex, verifyWords, type ContentReleaseHandlerOptions } from "./content-release";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * Дрифт-мониторинг опубликованных страниц: сравнивает живую страницу с
 * baseline-снимком, сохранённым при verify публикации (title, canonical,
 * description, H1, объём, noindex). Не блокирует — отчёт в manifest запуска.
 */

const driftPayloadSchema = z.object({
  projectId: uuidSchema,
  limit: z.int().min(1).max(50).default(20),
}).strict();

export interface DriftBaseline {
  liveUrl?: string;
  canonical?: string;
  title?: string;
  description?: string;
  h1?: string[];
  wordCount?: number;
  /** Все слова страницы на момент верификации — база для drift-check объёма. */
  pageWordCount?: number;
  verifiedAt?: string;
}

export interface DriftChange {
  field: "title" | "canonical" | "description" | "h1" | "word_count" | "noindex" | "status";
  was: string;
  now: string;
}

export interface DriftPageResult {
  itemId: string;
  slug: string;
  url: string;
  checkedAt: string;
  changes: DriftChange[];
  error?: string;
}

export interface PageDriftReport {
  checked: number;
  skipped: number;
  drifted: number;
  pages: DriftPageResult[];
  checkedAt: string;
}

function normalizeComparable(value: string | null | undefined): string {
  return normalizeText(value ?? "").toLowerCase();
}

function normalizeUrl(value: string | null | undefined): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    url.hash = "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "") || "/"}${url.search}`.toLowerCase();
  } catch {
    return normalizeComparable(value);
  }
}

const WORD_COUNT_TOLERANCE = 0.2;

/** Чистое сравнение baseline-снимка с текущими фактами страницы. */
export function diffLivePage(
  baseline: DriftBaseline,
  current: {
    status: number;
    title: string | null;
    description: string | null;
    canonical: string | null;
    h1: string[];
    wordCount: number;
    noindex: boolean;
  },
): DriftChange[] {
  const changes: DriftChange[] = [];
  if (current.status < 200 || current.status >= 300) {
    changes.push({ field: "status", was: "200", now: String(current.status) });
    return changes;
  }
  const pairs: Array<[DriftChange["field"], string | null | undefined, string | null | undefined]> = [
    ["title", baseline.title, current.title],
    ["description", baseline.description, current.description],
    ["canonical", baseline.canonical, current.canonical],
    ["h1", Array.isArray(baseline.h1) ? baseline.h1[0] : undefined, current.h1[0]],
  ];
  for (const [field, was, now] of pairs) {
    const wasNorm = field === "canonical" ? normalizeUrl(was) : normalizeComparable(was);
    const nowNorm = field === "canonical" ? normalizeUrl(now) : normalizeComparable(now);
    if (wasNorm && nowNorm && wasNorm !== nowNorm) {
      changes.push({ field, was: was ?? "", now: now ?? "" });
    }
  }
  if (typeof baseline.pageWordCount === "number" && baseline.pageWordCount > 0) {
    const drift = Math.abs(current.wordCount - baseline.pageWordCount) / baseline.pageWordCount;
    if (drift > WORD_COUNT_TOLERANCE) {
      changes.push({
        field: "word_count",
        was: String(baseline.pageWordCount),
        now: String(current.wordCount),
      });
    }
  }
  if (current.noindex) {
    changes.push({ field: "noindex", was: "index", now: "noindex" });
  }
  return changes;
}

function asBaseline(response: Record<string, unknown>): DriftBaseline | null {
  if (typeof response.title !== "string" || typeof response.canonical !== "string") return null;
  return {
    liveUrl: typeof response.liveUrl === "string" ? response.liveUrl : undefined,
    canonical: response.canonical,
    title: response.title,
    description: typeof response.description === "string" ? response.description : undefined,
    h1: Array.isArray(response.h1) ? response.h1.filter((v): v is string => typeof v === "string") : undefined,
    wordCount: typeof response.wordCount === "number" ? response.wordCount : undefined,
    pageWordCount: typeof response.pageWordCount === "number" ? response.pageWordCount : undefined,
    verifiedAt: typeof response.verifiedAt === "string" ? response.verifiedAt : undefined,
  };
}

export function createPageDriftHandler(options: ContentReleaseHandlerOptions): JobHandler {
  return {
    id: "page_drift_check",
    kinds: ["page_drift_check"],
    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "page_drift_check: работает только в service-lane");
      }
      const payload = driftPayloadSchema.parse(ctx.job.payload);
      const report = await options.contentStore.withRun(ctx.job.runId, async (context) => {
        if (payload.projectId !== context.projectId) {
          throw new JobError("validation", "page_drift_check: payload.projectId не совпадает с run");
        }
        const items = await listContentItems(context.db, context.actor, context.projectId, 200);
        const candidates = items
          .filter((item) => item.status === "published" && item.primaryUrl)
          .slice(0, payload.limit);

        const pages: DriftPageResult[] = [];
        let skipped = 0;
        const robotsByOrigin = new Map<string, ReturnType<typeof parseRobots> | null>();
        const userAgent = ctx.env.CRAWL_USER_AGENT;
        const loadRobots = async (target: string): Promise<ReturnType<typeof parseRobots> | null> => {
          const robotsUrl = robotsUrlFor(target);
          const origin = new URL(robotsUrl).origin;
          if (robotsByOrigin.has(origin)) return robotsByOrigin.get(origin) ?? null;
          let robots: ReturnType<typeof parseRobots> | null = null;
          try {
            const response = await fetchPage(robotsUrl, {
              transport: options.transport,
              resolveHost: options.resolveHost,
              internalAllowlist: options.internalAllowlist,
              signal: ctx.signal,
              timeoutMs: ctx.env.CRAWL_TIMEOUT_MS,
              maxBytes: 64 * 1024,
              userAgent,
              maxRedirects: 3,
            });
            if (response.status !== 404 && response.status !== 410 && response.ok && !response.truncated) {
              robots = parseRobots(response.body);
            }
          } catch {
            robots = null;
          }
          robotsByOrigin.set(origin, robots);
          return robots;
        };
        for (const item of candidates) {
          if (ctx.signal.aborted) throw new JobError("cancelled", "page_drift_check aborted");
          const publications = await listPublications(context.db, { itemId: item.id, limit: 10 });
          let baseline: DriftBaseline | null = null;
          let url = item.primaryUrl;
          for (const publication of publications) {
            if (!["published", "rolled_back"].includes(publication.status)) continue;
            const response = await getLatestPublicationAttemptResponse(context.db, publication.id);
            const parsed = response ? asBaseline(response) : null;
            if (parsed) {
              baseline = parsed;
              url = parsed.liveUrl ?? item.primaryUrl ?? url;
              break;
            }
          }
          if (!baseline || !url) {
            skipped += 1;
            continue;
          }
          const checkedAt = new Date().toISOString();
          try {
            const robots = await loadRobots(url);
            if (robots && !isAllowedByRobots(robots, url, userAgent)) {
              pages.push({
                itemId: item.id,
                slug: item.slug,
                url,
                checkedAt,
                changes: [],
                error: "disallowed by robots.txt",
              });
              continue;
            }
            const page = await fetchPage(url, {
              transport: options.transport,
              resolveHost: options.resolveHost,
              internalAllowlist: options.internalAllowlist,
              signal: ctx.signal,
              timeoutMs: ctx.env.CRAWL_TIMEOUT_MS,
              maxBytes: ctx.env.CRAWL_MAX_BYTES,
              userAgent: ctx.env.CRAWL_USER_AGENT,
              maxRedirects: 5,
            });
            const facts = extractPageFacts(page.body, page.finalUrl, { contentType: page.contentType });
            const changes = diffLivePage(baseline, {
              status: page.status,
              title: facts.title,
              description: facts.description,
              canonical: facts.canonical,
              h1: facts.h1,
              wordCount: verifyWords(facts.text ?? "").length,
              noindex: hasNoindex(page.headers, facts.metaRobots),
            });
            pages.push({ itemId: item.id, slug: item.slug, url, checkedAt, changes });
          } catch (error) {
            pages.push({
              itemId: item.id,
              slug: item.slug,
              url,
              checkedAt,
              changes: [],
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        const drifted = pages.filter((page) => page.changes.length > 0).length;
        const result: PageDriftReport = {
          checked: pages.length,
          skipped,
          drifted,
          pages,
          checkedAt: new Date().toISOString(),
        };
        if (options.store) {
          await options.store.updateRunManifest(ctx.job.runId, { pageDrift: result });
        }
        ctx.log.info("page drift check done", { checked: result.checked, drifted, skipped });
        return result;
      });
      return { completeness: report.checked === 0 && report.skipped > 0 ? 0.5 : 1 };
    },
  };
}
