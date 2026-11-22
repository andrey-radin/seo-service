import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  TOPICS_PROMPT_VERSION,
  TOPICS_TASK_KIND,
  buildTopicsMessages,
  topicsCsv,
  topicsInputSchema,
  topicsInputHash,
  topicsOutputSchema,
  type TopicRow,
  type TopicRowReport,
  type TopicsOutput,
  type TopicsReport,
  type TopicsWordstatState,
} from "@seo/content";
import { LlmError, type LlmProvider, type LlmUsage } from "@seo/llm";
import { JobError, type Env } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";
import { frequencyByPhrase, loadWordstatCache } from "./wordstat-cache";

/**
 * PH-01, волна 2: навык `seo-topics` — темы для статей.
 *
 * Отдельный сервисный kind `topics_generate` (по образцу `content_generate`):
 * темы строятся по нише и семантическому ядру, частотность — только из
 * глобального кэша Wordstat. Если кэш пуст (сбор ждёт EXT-01), ключи идут без
 * чисел, а отчёт честно помечает «частоты не собраны» (§28.8).
 */

export interface TopicsCachePort {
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

export interface TopicsHandlerOptions {
  providerFactory?: (env: Env) => LlmProvider;
  /** `llm_cache` (§9.12). Без порта шаг работает без кэша, но с LLM. */
  cache?: TopicsCachePort;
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

function nextTopicNotes(
  requested: number,
  actual: number,
  wordstatNote: string | null,
): string[] {
  const notes: string[] = [];
  if (wordstatNote) notes.push(wordstatNote);
  if (actual !== requested) {
    notes.push(`Запрошено ${requested} тем, рубрика вернула ${actual} — цифра не подгоняется`);
  }
  return notes;
}

/**
 * Ключи темы обогащаются частотой только по точному совпадению с кэшем;
 * отсутствие частоты — честный `null`, а не ноль (§28.8).
 */
function enrichTopics(
  topics: readonly TopicRow[],
  frequency: Map<string, number>,
): TopicRowReport[] {
  return topics.map((topic) => ({
    title: topic.title,
    intent: topic.intent,
    h2: topic.h2,
    keywords: topic.keywords.map((phrase) => ({
      phrase,
      shows: frequency.get(phrase.trim().toLowerCase()) ?? null,
    })),
    whyUnique: topic.whyUnique,
    notes: topic.notes,
  }));
}

function emptyReport(input: {
  brand: string;
  topic: string;
  region: string;
  count: number;
  semanticCore: string[];
  wordstat: TopicsWordstatState;
  generatedAt: string;
  notes: string[];
}): TopicsReport {
  return {
    status: "unavailable",
    model: null,
    promptVersion: TOPICS_PROMPT_VERSION,
    cached: false,
    usage: null,
    costUsd: null,
    reason: null,
    generatedAt: input.generatedAt,
    brand: input.brand,
    topic: input.topic,
    region: input.region,
    count: input.count,
    semanticCore: input.semanticCore,
    wordstat: input.wordstat,
    topics: [],
    notes: input.notes,
  };
}

export function createTopicsHandler(
  store: DomainStore,
  options: TopicsHandlerOptions = {},
): JobHandler {
  return {
    id: "topics_generate",
    kinds: ["topics_generate"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "topics_generate: темы для статей не требуют браузера — запустите в service-lane",
        );
      }

      const parsed = topicsInputSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `topics_generate: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ")}`,
        );
      }
      const payload = parsed.data;
      const now = options.now ?? (() => new Date());
      const generatedAt = now().toISOString();

      const wordstat = await loadWordstatCache(store, {
        useWordstat: payload.useWordstat,
        phrases: payload.semanticCore,
        region: payload.region,
      });
      const base = emptyReport({
        brand: payload.brand,
        topic: payload.topic,
        region: payload.region,
        count: payload.count,
        semanticCore: payload.semanticCore,
        wordstat,
        generatedAt,
        notes: wordstat.note ? [wordstat.note] : [],
      });

      const provider = options.providerFactory?.(ctx.env) ?? null;
      if (provider === null) {
        const report: TopicsReport = {
          ...base,
          reason: "LLM-провайдер не настроен (нет LLM_API_KEY/LLM_BASE_URL)",
        };
        await store.updateRunManifest(job.runId, { topics: report });
        log.info("topics generation skipped", { reason: report.reason });
        return { completeness: 0 };
      }

      const taskModel = options.resolveModel
        ? await options.resolveModel(TOPICS_TASK_KIND, job.runId)
        : null;
      if (options.resolveModel && taskModel === null) {
        const report: TopicsReport = {
          ...base,
          reason: "ни одна модель LLM не проходит политику workspace",
        };
        await store.updateRunManifest(job.runId, { topics: report });
        log.warn("topics generation blocked by llm policy");
        return { completeness: 0 };
      }
      const model = taskModel ?? modelFromEnv(ctx.env);
      const inputHash = topicsInputHash(payload, { wordstat: wordstat.rows });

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
            promptVersion: TOPICS_PROMPT_VERSION,
            model,
          });
          const parsedHit = hit ? topicsOutputSchema.safeParse(hit.output) : null;
          if (hit && parsedHit?.success) {
            value = parsedHit.data;
            cached = true;
            costUsd = hit.cost;
            log.info("topics cache hit", { inputHash });
          }
        } catch (error) {
          log.warn("topics cache read failed", { reason: reasonOf(error) });
        }
      }

      if (!cached) {
        try {
          const callOptions = {
            temperature: 0.5,
            maxTokens: 12_000,
            timeoutMs: 180_000,
            model,
          };
          const result = await provider.completeStructured({
            taskKind: TOPICS_TASK_KIND,
            schemaName: "topics_generate",
            schema: topicsOutputSchema,
            messages: buildTopicsMessages(payload, { wordstat: wordstat.rows }),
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
                promptVersion: TOPICS_PROMPT_VERSION,
                model,
                output: result.value,
                cost: result.completion.costUsd,
              });
            } catch (error) {
              log.warn("topics cache write failed", { reason: reasonOf(error) });
            }
          }
        } catch (error) {
          const report: TopicsReport = { ...base, reason: reasonOf(error) };
          await store.updateRunManifest(job.runId, { topics: report });
          log.warn("topics generation degraded to unavailable", { reason: report.reason });
          return { completeness: 0 };
        }
      }

      const output = value as TopicsOutput;
      const frequency = frequencyByPhrase(wordstat.rows);
      const report: TopicsReport = {
        ...base,
        status: "done",
        model: usedModel,
        cached,
        usage,
        costUsd,
        topics: enrichTopics(output.topics, frequency),
        notes: [
          ...nextTopicNotes(payload.count, output.topics.length, wordstat.note),
          ...output.notes,
        ],
      };

      const outputDir = resolve(ctx.env.REPORTS_DIR, job.runId);
      mkdirSync(outputDir, { recursive: true });
      const documentPath = resolve(outputDir, "topics.csv");
      writeFileSync(documentPath, topicsCsv(report), "utf8");

      await store.replaceReport(job.runId, {
        template: "topics_generate",
        format: "csv",
        path: documentPath,
        evidenceComplete: false,
      });

      await store.updateRunManifest(job.runId, { topics: report });

      log.info("topics finished", {
        model: usedModel,
        cached,
        topics: report.topics.length,
        path: documentPath,
      });
      return { completeness: 1 };
    },
  };
}
