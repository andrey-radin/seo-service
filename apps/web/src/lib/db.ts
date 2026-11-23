import { createDb, type DbHandle } from "@seo/db";
import { serverEnv } from "./server-env";

/**
 * Один пул на процесс Next (§23.3): hot-reload в dev переиспользует соединение.
 */

const globalForDb = globalThis as unknown as { __seoDb?: DbHandle };

export function getDatabase(): DbHandle {
  if (!globalForDb.__seoDb) {
    globalForDb.__seoDb = createDb(serverEnv().DATABASE_URL, {
      max: 10,
      workspaceId: serverEnv().APP_WORKSPACE_ID ?? undefined,
    });
  }
  return globalForDb.__seoDb;
}

export function getDb() {
  return getDatabase().db;
}
