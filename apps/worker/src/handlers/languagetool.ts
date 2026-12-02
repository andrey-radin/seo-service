import { fetchPage } from "@seo/crawler";
import { extractPageFacts } from "@seo/core";
import { JobError } from "@seo/shared";
import { languageToolCheck, type FetchLike } from "@seo/integrations";
import { mapWithConcurrency } from "./concurrency";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T3-05 `languagetool_check`: проверка орфографии и стиля через LanguageTool
 * (публичный API или self-hosted).
 *
 * Тексты страниц берутся через fetchPage + extractPageFacts (§28: не симулируем).
 * Публичный API лимитирует запрос ~20 КиБ — длинные страницы чанким.
 * Ошибки по странице не роняют прогон.
 */

export interface LanguageToolHandlerOptions {
  /** Загрузчик страниц (в тестах мокается). */
  loader?: typeof fetchPage;
  /** Клиент LanguageTool (в тестах мокается). */
  fetchImpl?: FetchLike;
  /** Максимум URL (по умолчанию 50). */
  maxUrls?: number;
}

export interface LanguageToolFinding {
  url: string;
  offset: number;
  length: number;
  message: string;
  shortMessage: string;
  replacements: string[];
  kind: "orthography" | "grammar" | "style" | "punctuation" | "typography" | "other";
  ruleId: string;
}

export interface LanguageToolPageReport {
  url: string;
  ok: boolean;
  error?: string;
  /** Байт текста отправлено на проверку. */
  textBytes: number;
  findings: LanguageToolFinding[];
}

export interface LanguageToolReport {
  checkedAt: string;
  lang: string;
  checked: number;
  failed: number;
  totalFindings: number;
  pages: LanguageToolPageReport[];
  notes: string[];
}

const MAX_CHUNK_BYTES = 20_000;
const DEFAULT_MAX_URLS = 50;
const CONCURRENCY = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Чанк текста по предложениям в пределах лимита байт. */
function chunkText(text: string, maxBytes: number): string[] {
  const sentences = text.split(/(?<=[.!?…])\s+/u);
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (Buffer.byteLength(sentence, "utf8") > maxBytes) continue;
    if (Buffer.byteLength(`${current} ${sentence}`, "utf8") > maxBytes) {
      if (current) chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createLanguageToolHandler(
  store: DomainStore,
  options: LanguageToolHandlerOptions = {},
): JobHandler {
  return {
    id: "languagetool_check",
    kinds: ["languagetool_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, env, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "languagetool_check: LanguageTool — HTTP API, запустите в service-lane",
        );
      }

      const maxUrls = options.maxUrls ?? DEFAULT_MAX_URLS;
      const rawUrls = Array.isArray(job.payload.urls)
        ? (job.payload.urls as unknown[]).filter(
            (u): u is string => typeof u === "string" && u.length > 0,
          )
        : [];
      const lang = payloadString(job.payload, "lang") ?? "ru";
      const fromCrawl = job.payload.fromCrawl !== false;
      const crawlLimitRaw = job.payload.crawlLimit;
      const crawlLimit =
        typeof crawlLimitRaw === "number" && Number.isFinite(crawlLimitRaw)
          ? Math.max(1, Math.min(50, Math.trunc(crawlLimitRaw)))
          : 10;

      let urls = [...rawUrls];
      const notes: string[] = [];
      if (urls.length === 0 && fromCrawl) {
        const pages = await store.listCrawlPages(job.runId, crawlLimit);
        urls = pages
          .map((page) => page.finalUrl ?? page.url)
          .filter((url): url is string => Boolean(url));
        if (urls.length === 0) {
          notes.push("краул пуст — проверьте, что прогон включает шаг crawl");
        }
      }
      if (urls.length > maxUrls) {
        notes.push(`список сокращён с ${urls.length} до ${maxUrls} URL`);
        urls = urls.slice(0, maxUrls);
      }
      if (urls.length === 0) {
        throw new JobError("validation", "languagetool_check: нет URL для проверки");
      }

      const userAgent = env.CRAWL_USER_AGENT ?? "seo-service-crawler/0.1";
      const loader = options.loader ?? fetchPage;
      const pages: LanguageToolPageReport[] = [];
      await mapWithConcurrency(urls, CONCURRENCY, async (url) => {
        try {
          const page = await loader(url, {
            userAgent,
            timeoutMs: 20_000,
          });
          if (!page.ok || !page.body) {
            pages.push({
              url,
              ok: false,
              error: `HTTP ${page.status}`,
              textBytes: 0,
              findings: [],
            });
            return;
          }
          const facts = extractPageFacts(page.body, url);
          const text = facts.text;
          const chunks = chunkText(text, MAX_CHUNK_BYTES);
          if (chunks.length === 0) {
            pages.push({ url, ok: true, textBytes: 0, findings: [] });
            return;
          }
          const findings: LanguageToolFinding[] = [];
          for (const chunk of chunks) {
            const result = await languageToolCheck({
              text: chunk,
              lang,
              level: "picky",
              baseUrl: env.LANGUAGETOOL_BASE_URL,
              apiKey: env.LANGUAGETOOL_API_KEY,
              fetchImpl: options.fetchImpl,
              timeoutMs: 20_000,
            });
            if (!result.ok) {
              pages.push({
                url,
                ok: false,
                error: result.error ?? "LanguageTool error",
                textBytes: Buffer.byteLength(text, "utf8"),
                findings: [],
              });
              return;
            }
            findings.push(
              ...result.json.matches.map((m): LanguageToolFinding => ({
                url,
                offset: m.offset,
                length: m.length,
                message: m.message,
                shortMessage: m.shortMessage,
                replacements: m.replacements,
                kind: m.kind,
                ruleId: m.ruleId,
              })),
            );
            await sleep(200); // бережём публичный API
          }
          pages.push({
            url,
            ok: true,
            textBytes: Buffer.byteLength(text, "utf8"),
            findings,
          });
        } catch (error) {
          pages.push({
            url,
            ok: false,
            error: (error as Error).message,
            textBytes: 0,
            findings: [],
          });
        }
      });

      const ordered = pages.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url));
      const failed = ordered.filter((page) => !page.ok).length;
      const totalFindings = ordered.reduce((sum, page) => sum + page.findings.length, 0);
      const report: LanguageToolReport = {
        checkedAt: new Date().toISOString(),
        lang,
        checked: ordered.length,
        failed,
        totalFindings,
        pages: ordered,
        notes,
      };
      await store.updateRunManifest(job.runId, { languagetool: report });

      log.info("languagetool_check finished", {
        checked: ordered.length,
        failed,
        totalFindings,
      });

      // Если все страницы упали из-за недоступности API — честный отказ
      if (ordered.length > 0 && ordered.every((p) => !p.ok)) {
        throw new JobError(
          "source_unavailable",
          "languagetool_check: все страницы недоступны (API или сеть)",
        );
      }
      return { completeness: ordered.length > 0 && failed < ordered.length ? 1 : 0 };
    },
  };
}
