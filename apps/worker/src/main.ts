import { readFileSync } from "node:fs";
import {
  ackNotificationOutbox,
  assertLocalContentAssetOwnership,
  bindScheduleRunEnqueuer,
  claimDueScheduleOccurrences,
  claimNotificationOutbox,
  createDb,
  createDbProviderBudgetStore,
  currentWorkspaceId,
  deliverPublicationNotification,
  enqueueRun,
  failScheduleOccurrence,
  generateStrategyRecommendations,
  getLlmCache,
  listDuplicateAuditVersions,
  listLlmSettings,
  llmFactsMap,
  markScheduleOccurrenceEnqueued,
  putLlmCache,
  readGrowthEvidence,
  recordLocalContentAsset,
  retryNotificationOutbox,
  retryScheduleOccurrence,
  saveStrategyRecommendations,
  scheduleEnqueueDeps,
} from "@seo/db";
import { chooseTaskModel, createLlmProvider, DurableLlmBudget } from "@seo/llm";
import { parseSerpFixtures } from "@seo/serp";
import type { Env } from "@seo/shared";
import { loadConfig } from "./config";
import { createGscTokenProvider } from "./gsc-auth";
import { createOutboxChannelDispatcher } from "./notifications/dispatch";
import { buildRegistry, createDbContentStore, createDbDomainStore } from "./handlers/index";
import type { GrowthToolsRepository } from "./handlers/index";
import { createLogger } from "./logger";
import { currentLlmContext } from "./llm-context";
import { startServiceMaintenance } from "./maintenance";
import { createDbQueue } from "./ports";
import { Worker } from "./worker";

/**
 * Точка входа worker-а (§23.1): один процесс — один lane.
 * service-worker и browser-worker запускаются разными службами/PM2.
 */

export interface RunWorkerOptions {
  env?: NodeJS.ProcessEnv;
}

/**
 * Фикстуры SERP — только для e2e/тестов: файл передаётся явно через
 * SERP_FIXTURE_FILE, провайдер в отчёте помечается `fixture:*`.
 */
function loadSerpOptions(env: NodeJS.ProcessEnv) {
  const cloud = {
    // AI Studio Search API v2: `Api-Key` без folderId для web/search.
    ...(env.YANDEX_SEARCH_API_KEY || env.YANDEX_CLOUD_SEARCH_API_KEY
      ? { apiKey: env.YANDEX_SEARCH_API_KEY ?? env.YANDEX_CLOUD_SEARCH_API_KEY }
      : {}),
    ...(env.YANDEX_FOLDER_ID || env.YANDEX_CLOUD_SEARCH_FOLDER_ID
      ? { folderId: env.YANDEX_FOLDER_ID ?? env.YANDEX_CLOUD_SEARCH_FOLDER_ID }
      : {}),
  };
  const fixtureFile = env.SERP_FIXTURE_FILE;
  if (!fixtureFile) return { cloud };
  const fixtures = parseSerpFixtures(JSON.parse(readFileSync(fixtureFile, "utf8")));
  return { cloud, fixtures };
}

/**
 * Интеграции индексации (§10.6–10.7). Токены берутся из валидированного env:
 * без них обработчик честно отказывает `no_rights`, а не изображает проверку.
 */
function loadIndexingOptions(env: Env) {
  const gsc = {
    ...(env.GSC_ACCESS_TOKEN ? { accessToken: env.GSC_ACCESS_TOKEN } : {}),
    ...(env.GSC_SITE_URL ? { siteUrl: env.GSC_SITE_URL } : {}),
  };
  const webmaster = {
    ...(env.YANDEX_WEBMASTER_TOKEN ? { accessToken: env.YANDEX_WEBMASTER_TOKEN } : {}),
    ...(env.YANDEX_WEBMASTER_USER_ID ? { userId: env.YANDEX_WEBMASTER_USER_ID } : {}),
    ...(env.YANDEX_WEBMASTER_HOST_ID ? { hostId: env.YANDEX_WEBMASTER_HOST_ID } : {}),
  };
  const indexNow = {
    ...(env.INDEXNOW_KEY ? { key: env.INDEXNOW_KEY } : {}),
  };
  return { gsc, webmaster, indexNow };
}

export async function main(options: RunWorkerOptions = {}): Promise<void> {
  const config = loadConfig(options.env ?? process.env);
  const logger = createLogger({
    name: `worker:${config.lane}`,
    fields: { workerId: config.workerId },
  });

  if (config.lane === "browser" && !config.env.BROWSER_VOLUME_ENCRYPTED) {
    throw new Error(
      "browser-worker запрещён на нешифрованном томе: включите BitLocker/LUKS " +
        "и задайте BROWSER_VOLUME_ENCRYPTED=1",
    );
  }

  const handle = createDb(config.env.DATABASE_URL);
  const queue = createDbQueue(handle);
  // LLM-провайдер подключается только при наличии ключа/базового URL: иначе
  // шаг llm честно пишет unavailable, а не изображает вызов.
  const providerBudgetStore = createDbProviderBudgetStore(handle.db);
  const llm =
    config.env.LLM_API_KEY || config.env.LLM_BASE_URL
      ? {
          providerFactory: (env: typeof config.env) => createLlmProvider(env, {
            budget: new DurableLlmBudget({
              store: providerBudgetStore,
              context: () => {
                const context = currentLlmContext();
                if (!context) throw new Error("LLM budget requires a job execution context");
                return context;
              },
              inputUsdPer1M: env.LLM_PRICE_INPUT_PER_1M,
              outputUsdPer1M: env.LLM_PRICE_OUTPUT_PER_1M,
            }),
          }),
        }
      : undefined;

  /** Выбор модели по настройке workspace и её доступности в каталоге. */
  const resolveModel = async (taskKind: string, _runId: string): Promise<string | null> => {
    const defaultModel = config.env.LLM_MODEL ?? config.env.OPENCODE_GO_MODEL ?? "";
    const workspaceId = currentWorkspaceId();
    if (!workspaceId) {
      throw new Error("LLM model resolution requires a job workspace scope");
    }
    const [facts, settings] = await Promise.all([
      llmFactsMap(handle.db),
      listLlmSettings(handle.db, workspaceId),
    ]);
    // Пока каталог не синхронизирован, используем заданную модель провайдера.
    if (facts.size === 0) {
      logger.warn("llm catalog is empty, using env model", {
        taskKind,
        model: defaultModel,
      });
      return defaultModel || null;
    }
    const setting = settings.find((row) => row.task === taskKind) ?? null;
    const choice = chooseTaskModel({
      preferred: setting?.modelId ?? null,
      fallback: setting?.fallback ?? [],
      defaultModel,
      facts,
    });
    if (choice.model === null) {
      logger.warn("no available llm model", { taskKind, skipped: choice.skipped });
    }
    return choice.model;
  };
  // F-T3-03: контент кэшируется как scope=client — без project_id нельзя (§28.56).
  const contentCache = {
    get: (input: { projectId: string; inputHash: string; promptVersion: string; model: string }) =>
      getLlmCache(handle.db, { taskKind: "content_generate", scope: "client", ...input }),
    put: (input: {
      projectId: string;
      inputHash: string;
      promptVersion: string;
      model: string;
      output: unknown;
      cost: number;
    }) =>
      putLlmCache(handle.db, {
        taskKind: "content_generate",
        scope: "client",
        ...input,
      }).then(() => undefined),
  };
  // PH-01 волна 2: две LLM-рубрики кэшируются так же — scope=client по project_id.
  const rubricCache = (taskKind: string) => ({
    get: (input: { projectId: string; inputHash: string; promptVersion: string; model: string }) =>
      getLlmCache(handle.db, { taskKind, scope: "client", ...input }),
    put: (input: {
      projectId: string;
      inputHash: string;
      promptVersion: string;
      model: string;
      output: unknown;
      cost: number;
    }) =>
      putLlmCache(handle.db, { taskKind, scope: "client", ...input }).then(() => undefined),
  });
  const domainStore = createDbDomainStore(handle.db);
  const contentStore = createDbContentStore(handle.db);
  const gscTokenProvider = createGscTokenProvider(config.env);
  const serpOptions = loadSerpOptions(options.env ?? process.env);
  const growthRepository: GrowthToolsRepository = {
    listDuplicateVersions: (context, input) => listDuplicateAuditVersions(context.db, context.actor, input),
    assertCoverOwnership: (context, input) => assertLocalContentAssetOwnership(context.db, context.actor, input),
    saveCover: (context, input) => recordLocalContentAsset(context.db, context.actor, input),
    readEvidence: (context, input) => readGrowthEvidence(context.db, context.actor, input),
    saveRecommendations: (context, input) => saveStrategyRecommendations(context.db, context.actor, input),
  };
  const scheduleEnqueuer = bindScheduleRunEnqueuer(
    handle.db,
    enqueueRun,
    (db, actor) => scheduleEnqueueDeps(db, actor, config.env),
  );
  const schedulerDeps = {
    claim: (input: { workspaceId: string; now?: Date; limit?: number }) =>
      claimDueScheduleOccurrences(handle.db, input),
    enqueue: scheduleEnqueuer.enqueue,
    markEnqueued: (input: { workspaceId: string; occurrenceId: string; runId: string }) =>
      markScheduleOccurrenceEnqueued(handle.db, input),
    retry: (input: { workspaceId: string; occurrenceId: string; error: unknown; retryAt?: Date }) =>
      retryScheduleOccurrence(handle.db, input),
    fail: (input: { workspaceId: string; occurrenceId: string; error: unknown }) =>
      failScheduleOccurrence(handle.db, input),
  };
  const deliverOutboxEvent = createOutboxChannelDispatcher({
    deliverPublication: (event, context) => deliverPublicationNotification(handle.db, event, context),
    env: config.env,
  });
  const outboxDeps = {
    outbox: {
      claim: (input: { workspaceId: string; eventId?: string; now?: Date; limit?: number; maxAttempts?: number }) =>
        claimNotificationOutbox(handle.db, input),
      ack: (input: { workspaceId: string; eventId: string; attempt: number }) =>
        ackNotificationOutbox(handle.db, input),
      retry: (input: {
        workspaceId: string;
        eventId: string;
        attempt: number;
        error: unknown;
        permanent?: boolean;
        maxAttempts?: number;
      }) => retryNotificationOutbox(handle.db, input),
    },
    deliver: deliverOutboxEvent,
  };
  const worker = new Worker({
    queue,
    config,
    registry: buildRegistry([], {
      store: domainStore,
      wordstatCollect: {
        ...(process.env.WORDSTAT_COOKIES_PATH ? { cookiesPath: process.env.WORDSTAT_COOKIES_PATH } : {}),
        ...(process.env.WORDSTAT_STORAGE_STATE_PATH ? { storageStatePath: process.env.WORDSTAT_STORAGE_STATE_PATH } : {}),
        ...(process.env.WORDSTAT_CHROME_PATH ? { executablePath: process.env.WORDSTAT_CHROME_PATH } : {}),
      },
      serp: serpOptions,
      indexing: { ...loadIndexingOptions(config.env), gscTokenProvider },
      integrations: { gscTokenProvider },
      copywriting: { serp: serpOptions },
      optimizationScore: { serp: serpOptions },
      ...(llm ? { llm: { ...llm, resolveModel } } : {}),
      // Патч v3.8.1 §2: LLM-уровень качества цитирования в neuro_check —
      // тот же провайдер окружения и политика выбора модели (§9.3).
      ...(llm ? { neuro: { citationProviderFactory: llm.providerFactory, resolveModel } } : {}),
      content: {
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        cache: contentCache,
        resolveModel,
      },
      contentLifecycle: {
        contentStore,
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        cache: contentCache,
        resolveModel,
      },
      contentRelease: { contentStore },
      growthTools: { contentStore, repository: growthRepository },
      scheduler: schedulerDeps,
      outbox: outboxDeps,
      strategyAdvise: {
        contentStore,
        advisor: {
          advise: ({ actor, workspaceId, projectId, now }) =>
            generateStrategyRecommendations(handle.db, actor, { workspaceId, projectId, now }),
        },
      },
      metatags: {
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        cache: rubricCache("meta_tag_edit"),
        resolveModel,
      },
      topics: {
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        cache: rubricCache("topics_generate"),
        resolveModel,
      },
      chat: {
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        resolveModel,
      },
    }),
    logger,
  });

  const stopMaintenance = config.lane === "service"
    ? startServiceMaintenance({ handle, scheduler: schedulerDeps, outbox: outboxDeps, log: logger })
    : undefined;

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("signal received", { signal });
    void stopMaintenance?.().catch((error: unknown) => {
      logger.error("maintenance shutdown failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    void worker.stop(signal).catch((error: unknown) => {
      logger.error("shutdown failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  try {
    await worker.start();
  } finally {
    await stopMaintenance?.();
    await handle.close();
  }
}
