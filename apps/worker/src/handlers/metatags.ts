import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  META_TAG_PROMPT_VERSION,
  META_TAG_TASK_KIND,
  buildMetaTagMessages,
  metaTagEditCsv,
  metaTagEditInputSchema,
  metaTagEditSchema,
  metaTagInputHash,
  type MetaTagEditOutput,
  type MetaTagEditReport,
  type MetaTagPage,
  type MetaTagRow,
  type MetaTagRowReport,
  type MetaTagWordstatState,
} from "@seo/content";
import { LlmError, type LlmProvider, type LlmUsage } from "@seo/llm";
import { JobError, type Env } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";
import { loadWordstatCache } from "./wordstat-cache";

/**
 * PH-01, волна 2: навык `seo-metatags` — составление метатегов по семантике.
 *
 * Отдельный сервисный kind `meta_tag_edit` (по образцу `content_generate`): шаг
 * не ходит в сеть сам — LLM через провайдер, частотность только из глобального
 * кэша Wordstat. Ответ кэшируется по (project, input, promptVersion, model).
 * Любая ошибка LLM деградирует в `status=unavailable` и пометку, а не роняет
 * прогон (§9.6): отчёт честно говорит, что метатегов нет.
 */

export interface MetatagsCachePort {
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

export interface MetatagsHandlerOptions {
  providerFactory?: (env: Env) => LlmProvider;
  /** `llm_cache` (§9.12). Без порта шаг работает без кэша, но с LLM. */
  cache?: MetatagsCachePort;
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

function emptyReport(input: {
  brand: string;
  region: string;
  pageCount: number;
  wordstat: MetaTagWordstatState;
  generatedAt: string;
  notes: string[];
}): MetaTagEditReport {
  return {
    status: "unavailable",
    model: null,
    promptVersion: META_TAG_PROMPT_VERSION,
    cached: false,
    usage: null,
    costUsd: null,
    reason: null,
    generatedAt: input.generatedAt,
    brand: input.brand,
    region: input.region,
    pageCount: input.pageCount,
    wordstat: input.wordstat,
    rows: [],
    notes: input.notes,
  };
}

/**
 * Свести ответ LLM с входными страницами. Порядок строк — как во входе, а не
 * как вернула модель: отчёт покрывает каждую переданную страницу ровно один раз.
 * Если модель пропустила страницу, честно помечаем — метатеги не выдумываем.
 */
function joinRows(pages: readonly MetaTagPage[], rows: readonly MetaTagRow[]): MetaTagRowReport[] {
  const byUrl = new Map<string, MetaTagRow>();
  for (const row of rows) {
    if (!byUrl.has(row.url)) byUrl.set(row.url, row);
  }
  return pages.map((page) => {
    const hit = byUrl.get(page.url) ?? null;
    const oldTitle = page.title;
    const oldDescription = page.description;
    const changed =
      hit === null || (oldTitle === null && oldDescription === null)
        ? null
        : hit.newTitle !== oldTitle || hit.newDescription !== oldDescription;
    return hit === null
      ? {
          url: page.url,
          oldTitle,
          oldDescription,
          newTitle: null,
          newDescription: null,
          changed: null,
          keysUsed: [],
          notes: ["рубрика не вернула метатеги для этой страницы — не выдумываем"],
        }
      : {
          url: page.url,
          oldTitle,
          oldDescription,
          newTitle: hit.newTitle,
          newDescription: hit.newDescription,
          changed,
          keysUsed: hit.keysUsed,
          notes: hit.notes,
        };
  });
}

export function createMetatagsHandler(
  store: DomainStore,
  options: MetatagsHandlerOptions = {},
): JobHandler {
  return {
    id: "meta_tag_edit",
    kinds: ["meta_tag_edit"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "meta_tag_edit: составление метатегов не требует браузера — запустите в service-lane",
        );
      }

      const parsed = metaTagEditInputSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `meta_tag_edit: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ")}`,
        );
      }
      const payload = parsed.data;
      const now = options.now ?? (() => new Date());
      const generatedAt = now().toISOString();

      // Частоты по объединению кластеров всех страниц — один запрос к кэшу.
      const phrases = [...new Set(payload.pages.flatMap((page) => page.queries))];
      const wordstat = await loadWordstatCache(store, {
        useWordstat: payload.useWordstat,
        phrases,
        region: payload.region,
      });
      const notes: string[] = [];
      if (wordstat.note) notes.push(wordstat.note);

      const base = emptyReport({
        brand: payload.brand,
        region: payload.region,
        pageCount: payload.pages.length,
        wordstat,
        generatedAt,
        notes,
      });

      const provider = options.providerFactory?.(ctx.env) ?? null;
      if (provider === null) {
        const report: MetaTagEditReport = {
          ...base,
          reason: "LLM-провайдер не настроен (нет LLM_API_KEY/LLM_BASE_URL)",
        };
        await store.updateRunManifest(job.runId, { metatags: report });
        log.info("metatags generation skipped", { reason: report.reason });
        return { completeness: 0 };
      }

      // §9.3: модель задачи — из каталога и политики; env — только фолбэк.
      const taskModel = options.resolveModel
        ? await options.resolveModel(META_TAG_TASK_KIND, job.runId)
        : null;
      if (options.resolveModel && taskModel === null) {
        const report: MetaTagEditReport = {
          ...base,
          reason: "ни одна модель LLM не проходит политику workspace",
        };
        await store.updateRunManifest(job.runId, { metatags: report });
        log.warn("metatags generation blocked by llm policy");
        return { completeness: 0 };
      }
      const model = taskModel ?? modelFromEnv(ctx.env);
      const inputHash = metaTagInputHash(payload, { wordstat: wordstat.rows });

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
            promptVersion: META_TAG_PROMPT_VERSION,
            model,
          });
          const parsedHit = hit ? metaTagEditSchema.safeParse(hit.output) : null;
          if (hit && parsedHit?.success) {
            value = parsedHit.data;
            cached = true;
            costUsd = hit.cost;
            log.info("metatags cache hit", { inputHash });
          }
        } catch (error) {
          // Кэш — оптимизация, а не условие генерации.
          log.warn("metatags cache read failed", { reason: reasonOf(error) });
        }
      }

      if (!cached) {
        try {
          const callOptions = {
            temperature: 0.3,
            maxTokens: 12_000,
            timeoutMs: 180_000,
            model,
          };
          const result = await provider.completeStructured({
            taskKind: META_TAG_TASK_KIND,
            schemaName: "meta_tag_edit",
            schema: metaTagEditSchema,
            messages: buildMetaTagMessages(payload, { wordstat: wordstat.rows }),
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
                promptVersion: META_TAG_PROMPT_VERSION,
                model,
                output: result.value,
                cost: result.completion.costUsd,
              });
            } catch (error) {
              log.warn("metatags cache write failed", { reason: reasonOf(error) });
            }
          }
        } catch (error) {
          const report: MetaTagEditReport = { ...base, reason: reasonOf(error) };
          await store.updateRunManifest(job.runId, { metatags: report });
          log.warn("metatags generation degraded to unavailable", { reason: report.reason });
          return { completeness: 0 };
        }
      }

      const output = value as MetaTagEditOutput;
      const rows = joinRows(payload.pages, output.rows);
      const report: MetaTagEditReport = {
        ...base,
        status: "done",
        model: usedModel,
        cached,
        usage,
        costUsd,
        rows,
        notes: [...notes, ...output.notes],
      };

      const outputDir = resolve(ctx.env.REPORTS_DIR, job.runId);
      mkdirSync(outputDir, { recursive: true });
      const documentPath = resolve(outputDir, "meta-tags.csv");
      writeFileSync(documentPath, metaTagEditCsv(report), "utf8");

      await store.replaceReport(job.runId, {
        template: "meta_tag_edit",
        format: "csv",
        path: documentPath,
        evidenceComplete: false,
      });

      await store.updateRunManifest(job.runId, { metatags: report });

      log.info("metatags finished", {
        model: usedModel,
        cached,
        pages: rows.length,
        path: documentPath,
      });
      return { completeness: 1 };
    },
  };
}
