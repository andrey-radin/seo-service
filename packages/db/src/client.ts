import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema/index";

export type Database = NodePgDatabase<typeof schema>;

export interface DbHandle {
  db: Database;
  pool: Pool;
  close: () => Promise<void>;
}

export function createDb(
  connectionString: string,
  options?: { max?: number; workspaceId?: string },
): DbHandle {
  const workspaceId = options?.workspaceId ?? null;
  const pool = new Pool({
    connectionString,
    max: options?.max ?? 10,
    application_name: "seo-service",
  });
  // Единый GUC для RLS: каждое соединение pool-а знает workspace.
  pool.on("connect", (client) => {
    if (!workspaceId) return;
    void client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]).catch(() => undefined);
  });
  const db = drizzle(pool, { schema });
  return {
    db,
    pool,
    close: async () => {
      await pool.end();
    },
  };
}

export { schema };
export type { schema as Schema };
