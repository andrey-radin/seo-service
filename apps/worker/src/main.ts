import { readFileSync } from "node:fs";
import {
  createDb,
  getLlmCache,
  getLlmPolicy,
  getRunWorkspaceId,
  listLlmSettings,
  llmFactsMap,
  policyConfigOf,
  putLlmCache,
} from "@seo/db";
import { chooseTaskModel, createLlmProvider } from "@seo/llm";
import { parseSerpFixtures } from "@seo/serp";
import { loadConfig } from "./config";
import { buildRegistry, createDbDomainStore } from "./handlers/index";
import { createLogger } from "./logger";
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
 * Интеграции индексации (§10.6–10.7). Пока OAuth-flow не подключён, токены
 * берутся из env: без них обработчик честно отказывает `no_rights`, а не
 * изображает проверку.
 */
function loadIndexingOptions(env: NodeJS.ProcessEnv) {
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

export async function main(options: RunWorkerOptions = {}): Promise<void> {  const config = loadConfig(options.env ?? process.env);
  const logger = createLogger({
    name: `worker:${config.lane}`,
    fields: { workerId: config.workerId },
  });

  if (config.lane === "browser" && !config.env.BROWSER_VOLUME_ENCRYPTED) {
    throw new Error(
      "browser-worker запрещён на нешифрованном томе: задайте BROWSER_VOLUME_ENCRYPTED=1 " +
        "после принятия риска profile_encryption_risk (§28.42)",
    );
  }

  const handle = createDb(config.env.DATABASE_URL, {
    workspaceId: config.env.APP_WORKSPACE_ID ?? undefined,
  });
  const queue = createDbQueue(handle.db);
  // LLM-провайдер подключается только при наличии ключа/базового URL: иначе
  // шаг llm честно пишет unavailable, а не изображает вызов.
  const llm =
    config.env.LLM_API_KEY || config.env.LLM_BASE_URL
      ? { providerFactory: (env: typeof config.env) => createLlmProvider(env) }
      : undefined;

  /**
   * §9.3/§9.4: модель для задачи. Читаем настройку workspace, факты каталога и
   * политику при каждом вызове — правка в админке применяется без перезапуска
   * воркера. Модель, которую политика не пропускает, не используется даже если
   * она записана в настройке: иначе запрет был бы декоративным.
   */
  const resolveModel = async (taskKind: string, runId: string): Promise<string | null> => {
    const defaultModel = config.env.LLM_MODEL ?? config.env.OPENCODE_GO_MODEL ?? "";
    const workspaceId = await getRunWorkspaceId(handle.db, runId);
    if (!workspaceId) {
      // Workspace не найден (run удалён/чужой) — не подставляем чужую
      // настройку: работаем на модели из окружения.
      return defaultModel || null;
    }
    const [facts, settings, policyRow] = await Promise.all([
      llmFactsMap(handle.db),
      listLlmSettings(handle.db, workspaceId),
      getLlmPolicy(handle.db, workspaceId),
    ]);
    // Каталог ещё ни разу не синхронизирован: фактов нет, значит политику
    // применить не к чему. Работаем на модели из окружения и честно
    // предупреждаем — иначе первый же запуск после установки молча терял бы
    // LLM-шаги из-за пустой таблицы.
    if (facts.size === 0) {
      logger.warn("llm catalog is empty, using env model without policy check", {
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
      policy: policyConfigOf(policyRow),
    });
    if (choice.model === null) {
      logger.warn("llm model blocked by policy", { taskKind, skipped: choice.skipped });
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
  const worker = new Worker({
    queue,
    config,
    registry: buildRegistry([], {
      store: createDbDomainStore(handle.db),
      serp: loadSerpOptions(options.env ?? process.env),
      indexing: loadIndexingOptions(options.env ?? process.env),
      ...(llm ? { llm: { ...llm, resolveModel } } : {}),
      // Патч v3.8.1 §2: LLM-уровень качества цитирования в neuro_check —
      // тот же провайдер окружения и политика выбора модели (§9.3).
      ...(llm ? { neuro: { citationProviderFactory: llm.providerFactory, resolveModel } } : {}),
      content: {
        ...(llm ? { providerFactory: llm.providerFactory } : {}),
        cache: contentCache,
        resolveModel,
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

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("signal received", { signal });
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
    await handle.close();
  }
}
