import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CONTENT_TASK_KIND,
  PROMPT_VERSION,
  articleSchema,
  buildArticleMessages,
  buildGeoMessages,
  contentDocxBlocks,
  contentInputHash,
  contentPayloadSchema,
  geoMaterialsSchema,
  type ArticleOutput,
  type ContentReport,
  type ContentWordstatState,
  type GeoMaterialsOutput,
} from "@seo/content";
import { LlmError, type LlmProvider, type LlmUsage } from "@seo/llm";
import { buildDocx } from "@seo/reports";
import { JobError, type Env } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";

/**
 * F-T3-03: LLM-контент и GEO-материалы.
 *
 * Один сервисный kind на оба режима. Шаг не ходит в сеть сам: LLM — через
 * провайдер, частотность Wordstat — только из глобального кэша (сбор — отдельный
 * инструмент). Любая ошибка LLM деградирует в `status=unavailable` и пометку,
 * а не роняет прогон (§9.6): отчёт честно говорит, что материала нет.
 */

export interface ContentCachePort {
  get(input: {
    projectId: string;
    inputHash: string;
    promptVersion: string;
    model: string;
  }): Promise<{ output: unknown; cost: number } | null>;
  put(input: {
    projectId: string;
    inputHash: string;
    promptVersion: string;
    model: string;
    output: unknown;
    cost: number;
  }): Promise<void>;
}

export interface ContentHandlerOptions {
  providerFactory?: (env: Env) => LlmProvider;
  /** `llm_cache` (§9.12). Без порта шаг работает без кэша, но с LLM. */
  cache?: ContentCachePort;
  /** §9.3: модель для задачи из каталога и политики. */
  resolveModel?: ModelResolver;
  now?: () => Date;
}

function reasonOf(error: unknown): string {
  if (error instanceof LlmError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function modelFromEnv(env: Env): string {
  return env.LLM_MODEL ?? env.OPENCODE_GO_MODEL;
}

async function loadWordstat(
  store: DomainStore,
  payload: { useWordstat: boolean; semanticCore: readonly string[]; region: string },
): Promise<ContentWordstatState> {
  if (!payload.useWordstat) {
    return { requested: false, rows: [], note: null };
  }
  if (payload.semanticCore.length === 0) {
    return {
      requested: true,
      rows: [],
      note: "Семантическое ядро пустое — частотность Wordstat не запрашивалась",
    };
  }
  const rows = await store.listWordstatFrequencies({
    phrases: payload.semanticCore,
    region: payload.region,
    limit: 500,
  });
  return {
    requested: true,
    rows: rows.map((row) => ({
      phrase: row.phrase,
      shows: row.shows,
      freqType: row.freqType,
    })),
    note:
      rows.length === 0
        ? "Частотность Wordstat недоступна: в кэше нет данных — материал построен без неё"
        : null,
  };
}

function emptyReport(input: {
  mode: "article" | "geo";
  brand: string;
  topic: string;
  region: string;
  articleType: "informational" | "commercial" | null;
  wordCount: number | null;
  count: number | null;
  engines: string[] | null;
  wordstat: ContentWordstatState;
  generatedAt: string;
  notes: string[];
}): ContentReport {
  return {
    status: "unavailable",
    mode: input.mode,
    model: null,
    promptVersion: PROMPT_VERSION,
    cached: false,
    usage: null,
    costUsd: null,
    reason: null,
    generatedAt: input.generatedAt,
    brand: input.brand,
    topic: input.topic,
    region: input.region,
    articleType: input.articleType,
    wordCount: input.wordCount,
    count: input.count,
    engines: input.engines,
    wordstat: input.wordstat,
    article: null,
    geo: null,
    document: null,
    notes: input.notes,
  };
}

export function createContentHandler(
  store: DomainStore,
  options: ContentHandlerOptions = {},
): JobHandler {
  return {
    id: "content_generate",
    kinds: ["content_generate"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "content_generate: LLM не требует браузера — запустите в service-lane",
        );
      }

      const parsed = contentPayloadSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `content_generate: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ")}`,
        );
      }
      const payload = parsed.data;
      const now = options.now ?? (() => new Date());
      const generatedAt = now().toISOString();

      const wordstat = await loadWordstat(store, payload);
      const notes: string[] = [];
      if (wordstat.note) notes.push(wordstat.note);

      const base = emptyReport({
        mode: payload.mode,
        brand: payload.brand,
        topic: payload.topic,
        region: payload.region,
        articleType: payload.mode === "article" ? payload.articleType : null,
        wordCount: payload.mode === "article" ? payload.wordCount : null,
        count: payload.mode === "geo" ? payload.count : null,
        engines: payload.mode === "geo" ? payload.engines : null,
        wordstat,
        generatedAt,
        notes,
      });

      const provider = options.providerFactory?.(ctx.env) ?? null;
      if (provider === null) {
        const report: ContentReport = {
          ...base,
          reason: "LLM-провайдер не настроен (нет LLM_API_KEY/LLM_BASE_URL)",
        };
        await store.updateRunManifest(job.runId, { content: report });
        log.info("content generation skipped", { reason: report.reason });
        return { completeness: 0 };
      }

      // §9.3: модель задачи — из каталога и политики; env — только фолбэк,
      // когда резолвер не подключён. `null` при резолвере — политика не
      // пропускает ни одну модель, и шаг должен стать недоступным.
      const taskModel = options.resolveModel
        ? await options.resolveModel(CONTENT_TASK_KIND, job.runId)
        : null;
      if (options.resolveModel && taskModel === null) {
        const report: ContentReport = {
          ...base,
          reason: "ни одна модель LLM не проходит политику workspace",
        };
        await store.updateRunManifest(job.runId, { content: report });
        log.warn("content generation blocked by llm policy");
        return { completeness: 0 };
      }
      const model = taskModel ?? modelFromEnv(ctx.env);
      const inputHash = contentInputHash(payload, { wordstat: wordstat.rows });
      const schema = payload.mode === "article" ? articleSchema : geoMaterialsSchema;

      let value: unknown = null;
      let cached = false;
      let usage: LlmUsage | null = null;
      let costUsd: number | null = null;
      let usedModel = model;

      if (options.cache) {
        try {
          const hit = await options.cache.get({
            projectId: payload.projectId,
            inputHash,
            promptVersion: PROMPT_VERSION,
            model,
          });
          const parsedHit = hit ? schema.safeParse(hit.output) : null;
          if (hit && parsedHit?.success) {
            value = parsedHit.data;
            cached = true;
            costUsd = hit.cost;
            log.info("content cache hit", { mode: payload.mode, inputHash });
          }
        } catch (error) {
          // Кэш — оптимизация, а не условие генерации.
          log.warn("content cache read failed", { reason: reasonOf(error) });
        }
      }

      if (!cached) {
        try {
          // Статья на 3000 слов — это ~4500 токенов текста плюс JSON-обвязка.
          // Модель reasoning-класса тратит часть лимита на рассуждение, поэтому
          // держим запас: иначе finish_reason=length и пустой content.
          const maxTokens =
            payload.mode === "article"
              ? Math.min(32_000, Math.max(16_000, payload.wordCount * 6))
              : 16_000;
          const callOptions = {
            temperature: 0.4,
            maxTokens,
            timeoutMs: 300_000,
            model,
          };
          const result =
            payload.mode === "article"
              ? await provider.completeStructured({
                  taskKind: CONTENT_TASK_KIND,
                  schemaName: "seo_article",
                  schema: articleSchema,
                  messages: buildArticleMessages(payload, { wordstat: wordstat.rows }),
                  options: callOptions,
                  maxRetries: 1,
                })
              : await provider.completeStructured({
                  taskKind: CONTENT_TASK_KIND,
                  schemaName: "geo_materials",
                  schema: geoMaterialsSchema,
                  messages: buildGeoMessages(payload, { wordstat: wordstat.rows }),
                  options: callOptions,
                  maxRetries: 1,
                });
          value = result.value;
          usage = result.completion.usage;
          costUsd = result.completion.costUsd;
          usedModel = result.completion.model;

          if (options.cache) {
            try {
              await options.cache.put({
                projectId: payload.projectId,
                inputHash,
                promptVersion: PROMPT_VERSION,
                // Ключ ищем по модели из окружения, поэтому и пишем её.
                model,
                output: result.value,
                cost: result.completion.costUsd,
              });
            } catch (error) {
              log.warn("content cache write failed", { reason: reasonOf(error) });
            }
          }
        } catch (error) {
          const report: ContentReport = { ...base, reason: reasonOf(error) };
          await store.updateRunManifest(job.runId, { content: report });
          log.warn("content generation degraded to unavailable", { reason: report.reason });
          return { completeness: 0 };
        }
      }

      const article = payload.mode === "article" ? (value as ArticleOutput) : null;
      const geo = payload.mode === "geo" ? (value as GeoMaterialsOutput) : null;
      const report: ContentReport = {
        ...base,
        status: "done",
        model: usedModel,
        cached,
        usage,
        costUsd,
        article,
        geo,
        notes: [...notes, ...(article?.notes ?? geo?.notes ?? [])],
      };

      const outputDir = resolve(ctx.env.REPORTS_DIR, job.runId);
      mkdirSync(outputDir, { recursive: true });
      const fileName = payload.mode === "article" ? "seo-article.docx" : "geo-materials.docx";
      const documentPath = resolve(outputDir, fileName);
      const document = buildDocx({ blocks: contentDocxBlocks(report) });
      writeFileSync(documentPath, document);

      await store.replaceReport(job.runId, {
        template: payload.mode === "article" ? "seo_article" : "geo_materials",
        format: "docx",
        path: documentPath,
        evidenceComplete: false,
      });

      report.document = { format: "docx", path: documentPath, bytes: document.length };
      await store.updateRunManifest(job.runId, { content: report });

      log.info("content generation finished", {
        mode: payload.mode,
        model: usedModel,
        cached,
        path: documentPath,
        bytes: document.length,
      });
      return { completeness: 1 };
    },
  };
}
