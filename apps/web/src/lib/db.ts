import { createDb, type DbHandle } from "@seo/db";
import { serverEnv } from "./server-env";

/**
 * Один пул на процесс Next (§23.3): hot-reload в dev переиспользует соединение.
 * Tenant queries go through withWorkspace; there is no pool-wide GUC.
 */

const globalForDb = globalThis as unknown as { __seoDb?: DbHandle };

export function getDatabase(): DbHandle {
  if (!globalForDb.__seoDb) {
    globalForDb.__seoDb = createDb(serverEnv().DATABASE_URL, { max: 10 });
  }
  return globalForDb.__seoDb;
}

export function getDb() {
  return getDatabase().db;
}

export function withWorkspace<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
  return getDatabase().withWorkspace(workspaceId, operation);
}

export function withWorkspaceTransaction<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
  return getDatabase().withWorkspaceTransaction(workspaceId, operation);
}

export function withSystem<T>(operation: () => Promise<T>): Promise<T> {
  return getDatabase().withSystem(operation);
}
