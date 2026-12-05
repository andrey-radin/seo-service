import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema/index";

export type Database = NodePgDatabase<typeof schema>;

export interface DbHandle {
  /** Guarded facade: every query requires an explicit workspace/system scope. */
  db: Database;
  /** Unscoped adapter reserved for better-auth identity tables only. */
  identityDb: Database;
  pool: Pool;
  withWorkspace<T>(workspaceId: string, operation: () => Promise<T>): Promise<T>;
  withWorkspaceTransaction<T>(workspaceId: string, operation: () => Promise<T>): Promise<T>;
  /** Only for identity/bootstrap and the cross-workspace queue broker. */
  withSystem<T>(operation: () => Promise<T>): Promise<T>;
  close: () => Promise<void>;
}

interface DbScope {
  kind: "workspace" | "system";
  workspaceId: string | null;
  db: Database;
  active: boolean;
}

export class WorkspaceContextError extends Error {
  constructor() {
    super("Database query requires an explicit withWorkspace/withWorkspaceTransaction scope");
    this.name = "WorkspaceContextError";
  }
}

/**
 * pg deprecated (и уберёт в pg@9) client.query() поверх уже выполняющегося
 * запроса на одном соединении. Сериализуем вызовы promise-стиля на время
 * жизни scoped-соединения: Promise.all внутри withWorkspace/withSystem
 * (репозитории, handler'ы) остаётся корректным — провода pg и так
 * исполняет запросы последовательно.
 */
function serializeClientQueries(client: PoolClient): void {
  const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  let tail: Promise<void> = Promise.resolve();
  client.query = ((...args: unknown[]) => {
    const result = tail.then(() => rawQuery(...args)) as Promise<unknown>;
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }) as typeof client.query;
}

// Next.js can evaluate the workspace package in separate server/SSR module
// graphs. A module-local AsyncLocalStorage would make withWorkspace and the
// repository guards disagree, so keep one process-wide instance across copies.
const scopeKey = Symbol.for("seo-service.db-scopes");
const globalScopes = globalThis as unknown as Record<symbol, unknown>;
const scopes = (globalScopes[scopeKey] ??= new AsyncLocalStorage<DbScope>()) as AsyncLocalStorage<DbScope>;

function assertUuid(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new WorkspaceContextError();
  }
}

/** Workspace of the current operation, or null outside a tenant scope. */
export function currentWorkspaceId(): string | null {
  const scope = scopes.getStore();
  return scope?.active && scope.kind === "workspace" ? scope.workspaceId : null;
}

export function createDb(
  connectionString: string,
  options?: { max?: number },
): DbHandle {
  const pool = new Pool({
    connectionString,
    max: options?.max ?? 10,
    application_name: "seo-service",
  });

  const guardedDb = new Proxy({} as Database, {
    get(_target, property) {
      const scope = scopes.getStore();
      if (!scope || !scope.active) throw new WorkspaceContextError();
      const value = Reflect.get(scope.db, property, scope.db) as unknown;
      return typeof value === "function" ? value.bind(scope.db) : value;
    },
  });

  async function runWorkspaceScope<T>(
    workspaceId: string,
    db: Database,
    operation: () => Promise<T>,
  ): Promise<T> {
    return scopes.run(
      { kind: "workspace", workspaceId, db, active: true },
      async () => {
        try {
          return await operation();
        } finally {
          const scope = scopes.getStore();
          if (scope) scope.active = false;
        }
      },
    );
  }

  async function inWorkspace<T>(
    workspaceId: string,
    operation: () => Promise<T>,
    transactional: boolean,
  ): Promise<T> {
    assertUuid(workspaceId);
    const parent = scopes.getStore();
    if (parent?.kind === "workspace") {
      if (parent.workspaceId !== workspaceId) {
        throw new WorkspaceContextError();
      }
      if (!parent.active) throw new WorkspaceContextError();
      if (!transactional) return operation();
      return parent.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);
        return runWorkspaceScope(workspaceId, tx as unknown as Database, operation);
      });
    }

    const client = await pool.connect();
    serializeClientQueries(client);
    const scopedDb = drizzle(client, { schema });
    let failed = false;
    let discard = false;
    let callbackFailed = false;
    let connectionError: Error | undefined;
    let operationError: unknown;
    let result: T | undefined;
    try {
      if (transactional) {
        // Drizzle owns BEGIN/COMMIT/ROLLBACK. Publishing its transaction handle
        // makes nested repository transactions savepoints on the same connection.
        result = await scopedDb.transaction(async (tx) => {
          try {
            await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);
            return await runWorkspaceScope(workspaceId, tx as unknown as Database, operation);
          } catch (error) {
            callbackFailed = true;
            operationError = error;
            throw error;
          }
        });
      } else {
        // Session-level on this checked-out connection. It cannot leak to the next
        // borrower because we RESET before release; failures are never swallowed.
        await client.query("SELECT set_config('app.workspace_id', $1, false)", [workspaceId]);
        result = await runWorkspaceScope(workspaceId, scopedDb, operation);
      }
    } catch (error) {
      failed = true;
      operationError ??= error;
      // A callback error after Drizzle's successful ROLLBACK leaves the
      // connection healthy. BEGIN/COMMIT or a failed ROLLBACK requires discard.
      if (transactional && (!callbackFailed || error !== operationError)) {
        discard = true;
        connectionError = error instanceof Error ? error : new Error(String(error));
      }
    } finally {
      // A transaction-local GUC reverts at COMMIT/ROLLBACK; a session-level GUC
      // does not. RESET is harmless for both and covers failed BEGIN paths.
      if (!discard) {
        try {
          await client.query("RESET app.workspace_id");
        } catch (resetError) {
          discard = true;
          connectionError = resetError instanceof Error ? resetError : new Error(String(resetError));
        }
      }
      // Never reuse a connection whose rollback/reset failed. Preserve the
      // operation's error instead of masking it with cleanup errors.
      client.release(discard ? connectionError ?? new Error("Workspace connection cleanup failed") : undefined);
    }
    if (failed) throw operationError;
    if (connectionError) throw connectionError;
    return result as T;
  }

  return {
    db: guardedDb,
    identityDb: drizzle(pool, { schema }),
    pool,
    withWorkspace: (workspaceId, operation) => inWorkspace(workspaceId, operation, false),
    withWorkspaceTransaction: (workspaceId, operation) => inWorkspace(workspaceId, operation, true),
    withSystem: async (operation) => {
      const parent = scopes.getStore();
      if (parent) {
        if (!parent.active) throw new WorkspaceContextError();
        if (parent.kind === "system") return operation();
        // Broker calls from a tenant job use its existing connection and GUC;
        // never acquire another pool slot while the outer scope holds one.
        const nested: DbScope = { kind: "system", workspaceId: null, db: parent.db, active: true };
        return scopes.run(nested, async () => {
          try {
            return await operation();
          } finally {
            nested.active = false;
          }
        });
      }
      const client = await pool.connect();
      serializeClientQueries(client);
      const db = drizzle(client, { schema });
      try {
        return await scopes.run({ kind: "system", workspaceId: null, db, active: true }, async () => {
          try {
            return await operation();
          } finally {
            const scope = scopes.getStore();
            if (scope) scope.active = false;
          }
        });
      } finally {
        client.release();
      }
    },
    close: async () => {
      await pool.end();
    },
  };
}

export { schema };
export type { schema as Schema };
export type { PoolClient };
