import { readFileSync } from "node:fs";
import { createDb } from "@seo/db";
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
    ...(env.YANDEX_SEARCH_API_KEY ? { apiKey: env.YANDEX_SEARCH_API_KEY } : {}),
    ...(env.YANDEX_FOLDER_ID ? { folderId: env.YANDEX_FOLDER_ID } : {}),
  };
  const fixtureFile = env.SERP_FIXTURE_FILE;
  if (!fixtureFile) return { cloud };
  const fixtures = parseSerpFixtures(JSON.parse(readFileSync(fixtureFile, "utf8")));
  return { cloud, fixtures };
}

export async function main(options: RunWorkerOptions = {}): Promise<void> {
  const config = loadConfig(options.env ?? process.env);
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

  const handle = createDb(config.env.DATABASE_URL);
  const queue = createDbQueue(handle.db);
  const worker = new Worker({
    queue,
    config,
    registry: buildRegistry([], {
      store: createDbDomainStore(handle.db),
      serp: loadSerpOptions(options.env ?? process.env),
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
