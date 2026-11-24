import { fetchPage } from "@seo/crawler";
import { extractPageFacts } from "@seo/core";
import { JobError } from "@seo/shared";
import { mapWithConcurrency } from "./concurrency";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-24 `speller_check`: проверка орфографии через Яндекс.Спеллер
 * (http://webmaster.yandex.ru/spellcheck.xml — публичный XML-RPC, без ключа).
 *
 * Тексты страниц берём через fetchPage + extractPageFacts (не симулируем).
 * Спеллер принимает текст до ~10 000 байт за запрос — длинные страницы
 * чанким по предложениям. Ошибки по странице не роняют прогон (§28).
 */

export interface SpellerHandlerOptions {
  /** Загрузчик страниц (по умолчанию fetchPage краулера; в тестах мокается). */
  loader?: typeof fetchPage;
  /** HTTP-клиент Спеллера (тесты). */
  spellerFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Максимальный размер списка сверх схемы. */
  maxUrls?: number;
}

export interface SpellerFinding {
  url: string;
  /** Позиция слова в чанке. */
  code: number;
  pos: number;
  len: number;
  word: string;
  /** Варианты замены от Спеллера. */
  suggestions: string[];
}

export interface SpellerPageReport {
  url: string;
  ok: boolean;
  error?: string;
  /** Байт текста отправлено на проверку. */
  textBytes: number;
  findings: SpellerFinding[];
}

export interface SpellerReport {
  checkedAt: string;
  lang: string;
  checked: number;
  failed: number;
  totalFindings: number;
  pages: SpellerPageReport[];
  notes: string[];
}

const SPELLER_URL = "https://speller.yandex.net/services/spellservice.json/checkText";
const MAX_CHUNK_BYTES = 9_000;
const DEFAULT_MAX_URLS = 50;
const CONCURRENCY = 3;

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

interface SpellCheckResult {
  ok: boolean;
  error?: string;
  findings: SpellerFinding[];
}

/** Ошибка Спеллера (JSON API checkText). */
interface SpellerApiError {
  code?: unknown;
  pos?: unknown;
  row?: unknown;
  col?: unknown;
  len?: unknown;
  word?: unknown;
  s?: unknown;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Парсинг JSON-ответа checkText: массив ошибок с вариантами замены. */
function parseSpellCheckJson(json: unknown, url: string): SpellerFinding[] {
  if (!Array.isArray(json)) return [];
  return json
    .filter((entry): entry is SpellerApiError => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      url,
      code: num(entry.code) ?? 0,
      pos: num(entry.pos) ?? 0,
      len: num(entry.len) ?? 0,
      word: typeof entry.word === "string" ? entry.word : "",
      suggestions: Array.isArray(entry.s)
        ? entry.s.filter((s): s is string => typeof s === "string")
        : [],
    }))
    .filter((finding) => finding.word.length > 0);
}

async function checkChunk(
  text: string,
  lang: string,
  fetchImpl: ((url: string, init?: RequestInit) => Promise<Response>) | undefined,
): Promise<SpellCheckResult> {
  const body = new URLSearchParams({
    text,
    lang,
    format: "plain",
    options: "4", // IGNORE_DIGITS: не проверять слова с цифрами
  }).toString();
  try {
    const doFetch = fetchImpl ?? fetch;
    const response = await doFetch(SPELLER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}`, findings: [] };
    }
    const json: unknown = await response.json().catch(() => null);
    if (json === null) return { ok: false, error: "ответ Спеллера не JSON", findings: [] };
    return { ok: true, findings: parseSpellCheckJson(json, "") };
  } catch (error) {
    return { ok: false, error: (error as Error).message, findings: [] };
  }
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function createSpellerHandler(
  store: DomainStore,
  options: SpellerHandlerOptions = {},
): JobHandler {
  return {
    id: "speller_check",
    kinds: ["speller_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, env, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "speller_check: Спеллер — HTTP API, запустите в service-lane",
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
        throw new JobError("validation", "speller_check: нет URL для проверки");
      }

      const userAgent = env.CRAWL_USER_AGENT ?? "seo-service-crawler/0.1";
      const loader = options.loader ?? fetchPage;
      const pages: SpellerPageReport[] = [];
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
          const findings: SpellerFinding[] = [];
          for (const chunk of chunks) {
            const result = await checkChunk(chunk, lang, options.spellerFetch);
            if (!result.ok) {
              pages.push({
                url,
                ok: false,
                error: result.error ?? "speller error",
                textBytes: Buffer.byteLength(text, "utf8"),
                findings: [],
              });
              return;
            }
            findings.push(...result.findings);
            await sleep(100); // бережём публичный API
          }
          pages.push({
            url,
            ok: true,
            textBytes: Buffer.byteLength(text, "utf8"),
            findings: findings.map((finding) => ({ ...finding, url })),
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
      const report: SpellerReport = {
        checkedAt: new Date().toISOString(),
        lang,
        checked: ordered.length,
        failed,
        totalFindings,
        pages: ordered,
        notes,
      };
      await store.updateRunManifest(job.runId, { speller: report });

      log.info("speller_check finished", {
        checked: ordered.length,
        failed,
        totalFindings,
      });
      return { completeness: ordered.length > 0 && failed < ordered.length ? 1 : 0 };
    },
  };
}
