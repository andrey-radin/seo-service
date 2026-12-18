import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as migrationRunner from "./migrate";
import { runs } from "./schema";

const migrationPath = resolve(import.meta.dirname, "../migrations/0120_queue_run_cancel_state.sql");
const runnerPath = resolve(import.meta.dirname, "./migrate.ts");

/** Remove SQL comments while preserving literals and dollar-quoted function bodies. */
function executableSql(source: string): string {
  let result = "";
  let index = 0;
  let blockDepth = 0;
  let quote: "'" | '"' | null = null;
  let dollarTag = "";

  while (index < source.length) {
    const char = source[index]!;
    const next = source[index + 1];
    if (blockDepth > 0) {
      if (char === "/" && next === "*") {
        blockDepth += 1;
        index += 2;
      } else if (char === "*" && next === "/") {
        blockDepth -= 1;
        index += 2;
      } else {
        result += " ";
        index += 1;
      }
      continue;
    }
    if (quote) {
      result += char;
      index += 1;
      if (char === quote) {
        if (source[index] === quote) {
          result += source[index];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (dollarTag) {
      if (source.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = "";
      } else {
        result += char;
        index += 1;
      }
      continue;
    }
    if (char === "-" && next === "-") {
      while (index < source.length && source[index] !== "\n") index += 1;
      result += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      blockDepth = 1;
      index += 2;
      result += " ";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      result += char;
      index += 1;
      continue;
    }
    if (char === "$") {
      const tag = source.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$/)?.[0];
      if (tag) {
        dollarTag = tag;
        result += tag;
        index += tag.length;
        continue;
      }
    }
    result += char;
    index += 1;
  }
  return result.replace(/\s+/g, " ").trim();
}

describe("durable run cancellation migration contract", () => {
  it("adds the run marker before replacing the claim broker with a cancellation guard", () => {
    expect(existsSync(migrationPath)).toBe(true);
    const normalized = executableSql(readFileSync(migrationPath, "utf8"));
    const columnStatement =
      "ALTER TABLE public.runs ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;";
    const columnIndex = normalized.indexOf(columnStatement);
    const functionIndex = normalized.indexOf("CREATE OR REPLACE FUNCTION public.broker_claim_jobs");
    const broker = normalized.match(
      /CREATE OR REPLACE FUNCTION public\.broker_claim_jobs\([\s\S]*?AS \$broker_fn\$ ([\s\S]*?) \$broker_fn\$;/,
    );

    expect(columnIndex).toBeGreaterThan(-1);
    expect(functionIndex).toBeGreaterThan(columnIndex);
    expect(broker).not.toBeNull();
    const body = broker![1]!;
    const candidates = body.match(/WITH candidate_runs AS \(([\s\S]*?)\), candidate_jobs AS \(/);
    expect(candidates).not.toBeNull();
    expect(candidates![1]).toContain("r.status IN ('queued', 'running')");
    expect(candidates![1]).toContain("AND NOT r.cancel_requested");
    expect(candidates![1]).toContain("FOR UPDATE OF r SKIP LOCKED");
    expect(normalized).toContain("LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog");
    expect(normalized).toContain(
      "ALTER FUNCTION public.broker_claim_jobs(text, text, integer) OWNER TO seo_rls_helper;",
    );
    expect(normalized).toContain(
      "GRANT EXECUTE ON FUNCTION public.broker_claim_jobs(text, text, integer) TO seo;",
    );

    const column = (getTableColumns(runs) as unknown as Record<string, {
      name: string; notNull: boolean; hasDefault: boolean; default: unknown;
    }>).cancelRequested!;
    expect(column).toBeDefined();
    expect(column.name).toBe("cancel_requested");
    expect(column.notNull).toBe(true);
    expect(column.hasDefault).toBe(true);
    expect(column.default).toBe(false);
  });

  it("routes the broker replacement through the deployment admin", () => {
    const runner = readFileSync(runnerPath, "utf8");
    expect(runner).toContain(
      'const RUN_CANCEL_MIGRATION = "0120_queue_run_cancel_state.sql"',
    );
    expect(runner).toMatch(
      /PRIVILEGED_MIGRATIONS = new Set\(\[[\s\S]*?RUN_CANCEL_MIGRATION[\s\S]*?\]\)/,
    );
    const requiresPrivilegedMigration = (migrationRunner as unknown as {
      requiresPrivilegedMigration?: (file: string) => boolean;
    }).requiresPrivilegedMigration;
    expect(requiresPrivilegedMigration).toBeTypeOf("function");
    expect(requiresPrivilegedMigration!("0120_queue_run_cancel_state.sql")).toBe(true);
  });

  it("keeps the cancellation broker journal and DDL on one admin transaction", async () => {
    type ClientDouble = {
      connect(): Promise<void>;
      end(): Promise<void>;
      query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
    };
    const events: string[] = [];
    const migrator: ClientDouble = {
      async connect() { events.push("migrator:connect"); },
      async end() { events.push("migrator:end"); },
      async query(text) { events.push(`migrator:${text}`); return { rows: [] }; },
    };
    const admin: ClientDouble = {
      async connect() { events.push("admin:connect"); },
      async end() { events.push("admin:end"); },
      async query(text, values) {
        events.push(`admin:${text}${values ? `:${JSON.stringify(values)}` : ""}`);
        return { rows: [] };
      },
    };
    const createAdminClient = vi.fn(() => admin);
    const applyMigration = (migrationRunner as unknown as {
      applyMigration?: (
        client: ClientDouble,
        file: string,
        sqlText: string,
        privilegedAdminUrl?: string,
        createAdminClient?: (connectionString: string) => ClientDouble,
      ) => Promise<void>;
    }).applyMigration;
    expect(applyMigration).toBeTypeOf("function");

    await applyMigration!(
      migrator,
      "0120_queue_run_cancel_state.sql",
      "SELECT 1;",
      "postgres://deployment-admin/db",
      createAdminClient,
    );

    expect(createAdminClient).toHaveBeenCalledWith("postgres://deployment-admin/db");
    expect(events).toEqual([
      "admin:connect",
      "admin:BEGIN",
      expect.stringMatching(
        /^admin:INSERT INTO schema_migrations \(name, checksum\) VALUES \(\$1, \$2\):\["0120_queue_run_cancel_state\.sql","[a-f0-9]{64}"\]$/,
      ),
      "admin:SELECT 1;",
      "admin:COMMIT",
      "admin:end",
    ]);
  });
});
