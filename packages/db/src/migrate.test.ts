import { describe, expect, it, vi } from "vitest";
import * as migrationRunner from "./migrate";
import {
  assertAppliedMigrationChecksums,
  assertNoActiveWork,
  assertPrivilegedPreflightRole,
  requireHardeningAdminUrl,
  requirePreflightDatabaseUrl,
  requiresPrivilegedMigration,
  resolveBackupDatabaseUrl,
  resolveMigrationUrls,
  type PreflightClient,
} from "./migrate";

function queryClient(
  responder: (sql: string) => Array<Record<string, unknown>>,
): { client: PreflightClient; queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    client: {
      async query<T extends Record<string, unknown>>(sql: string): Promise<{ rows: T[] }> {
        queries.push(sql);
        return { rows: responder(sql) as T[] };
      },
    },
  };
}

interface MigrationClientDouble {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

type ApplyMigration = (
  client: MigrationClientDouble,
  file: string,
  sqlText: string,
  privilegedAdminUrl?: string,
  createAdminClient?: (connectionString: string) => MigrationClientDouble,
) => Promise<void>;

type PendingMigration = { file: string; sqlText: string };
type ApplyPendingMigrations = (
  client: MigrationClientDouble,
  migrations: readonly PendingMigration[],
  privilegedAdminUrl?: string,
  createAdminClient?: (connectionString: string) => MigrationClientDouble,
) => Promise<void>;

function applyMigrationForTest(): ApplyMigration {
  const candidate = (migrationRunner as unknown as { applyMigration?: ApplyMigration }).applyMigration;
  expect(candidate).toBeTypeOf("function");
  return candidate!;
}

function applyPendingMigrationsForTest(): ApplyPendingMigrations {
  const candidate = (migrationRunner as unknown as {
    applyPendingMigrations?: ApplyPendingMigrations;
  }).applyPendingMigrations;
  expect(candidate).toBeTypeOf("function");
  return candidate!;
}

function migrationClientDouble(
  name: string,
  events: string[],
  failSql?: string,
): MigrationClientDouble {
  return {
    async connect() { events.push(`${name}:connect`); },
    async end() { events.push(`${name}:end`); },
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
      events.push(`${name}:${text}${values ? `:${JSON.stringify(values)}` : ""}`);
      if (failSql && text.includes(failSql)) throw new Error("migration SQL failed");
      return { rows: [] };
    },
  };
}

describe("migration transaction routing", () => {
  it("keeps privileged journal, SQL and commit on the selected admin connection", async () => {
    const events: string[] = [];
    const migrator = migrationClientDouble("migrator", events);
    const admin = migrationClientDouble("admin", events);
    const createAdminClient = vi.fn(() => admin);
    const sqlText = "ALTER TABLE public.jobs ADD COLUMN credits_settled boolean;";

    await applyMigrationForTest()(
      migrator,
      "0119_queue_settlement_state.sql",
      sqlText,
      "postgres://deployment-admin/db",
      createAdminClient,
    );

    expect(createAdminClient).toHaveBeenCalledTimes(1);
    expect(createAdminClient).toHaveBeenCalledWith("postgres://deployment-admin/db");
    expect(events).toEqual([
      "admin:connect",
      "admin:BEGIN",
      expect.stringMatching(
        /^admin:INSERT INTO schema_migrations \(name, checksum\) VALUES \(\$1, \$2\):\["0119_queue_settlement_state\.sql","[a-f0-9]{64}"\]$/,
      ),
      `admin:${sqlText}`,
      "admin:COMMIT",
      "admin:end",
    ]);
  });

  it("rolls back a failed privileged migration on the same admin connection", async () => {
    const events: string[] = [];
    const migrator = migrationClientDouble("migrator", events);
    const admin = migrationClientDouble("admin", events, "INVALID MIGRATION SQL");
    const sqlText = "INVALID MIGRATION SQL";

    await expect(applyMigrationForTest()(
      migrator,
      "0119_queue_settlement_state.sql",
      sqlText,
      "postgres://deployment-admin/db",
      () => admin,
    )).rejects.toThrow("Migration 0119_queue_settlement_state.sql failed: migration SQL failed");

    expect(events).toEqual([
      "admin:connect",
      "admin:BEGIN",
      expect.stringMatching(
        /^admin:INSERT INTO schema_migrations \(name, checksum\) VALUES \(\$1, \$2\):\["0119_queue_settlement_state\.sql","[a-f0-9]{64}"\]$/,
      ),
      `admin:${sqlText}`,
      "admin:ROLLBACK",
      "admin:end",
    ]);
  });

  it("fails closed before connecting when a privileged admin URL is missing", async () => {
    const events: string[] = [];
    const migrator = migrationClientDouble("migrator", events);
    const createAdminClient = vi.fn(() => migrationClientDouble("admin", events));

    await expect(applyMigrationForTest()(
      migrator,
      "0119_queue_settlement_state.sql",
      "SELECT 1;",
      undefined,
      createAdminClient,
    )).rejects.toThrow("DEPLOYMENT_ADMIN_DATABASE_URL");

    expect(createAdminClient).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("keeps ordinary migrations on the migrator connection without ending it", async () => {
    const events: string[] = [];
    const migrator = migrationClientDouble("migrator", events);
    const createAdminClient = vi.fn(() => migrationClientDouble("admin", events));

    await applyMigrationForTest()(migrator, "0117_provider_budget_precision.sql", "SELECT 1;");

    expect(createAdminClient).not.toHaveBeenCalled();
    expect(events).toEqual([
      "migrator:BEGIN",
      expect.stringMatching(
        /^migrator:INSERT INTO schema_migrations \(name, checksum\) VALUES \(\$1, \$2\):\["0117_provider_budget_precision\.sql","[a-f0-9]{64}"\]$/,
      ),
      "migrator:SELECT 1;",
      "migrator:COMMIT",
    ]);
  });

  it("routes each pending migration through the shared per-file transaction seam", async () => {
    const events: string[] = [];
    const migrator = migrationClientDouble("migrator", events);
    const admin = migrationClientDouble("admin", events);
    const createAdminClient = vi.fn(() => admin);

    await applyPendingMigrationsForTest()(
      migrator,
      [
        { file: "0117_provider_budget_precision.sql", sqlText: "SELECT 1;" },
        { file: "0119_queue_settlement_state.sql", sqlText: "SELECT 2;" },
      ],
      "postgres://deployment-admin/db",
      createAdminClient,
    );

    expect(createAdminClient).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      "migrator:BEGIN",
      expect.stringMatching(/^migrator:INSERT INTO schema_migrations/),
      "migrator:SELECT 1;",
      "migrator:COMMIT",
      "admin:connect",
      "admin:BEGIN",
      expect.stringMatching(/^admin:INSERT INTO schema_migrations/),
      "admin:SELECT 2;",
      "admin:COMMIT",
      "admin:end",
    ]);
  });
});

describe("migration credential separation", () => {
  it("requires MIGRATION_DATABASE_URL without falling back to runtime DATABASE_URL", () => {
    expect(() => resolveMigrationUrls({ DATABASE_URL: "postgres://runtime/db" }))
      .toThrow("MIGRATION_DATABASE_URL is required");
    expect(resolveMigrationUrls({
      DATABASE_URL: "postgres://runtime/db",
      MIGRATION_DATABASE_URL: "postgres://migrator/db",
      DEPLOYMENT_ADMIN_DATABASE_URL: "postgres://admin/db",
      BACKUP_DATABASE_URL: "postgres://backup/db",
      PREFLIGHT_DATABASE_URL: "postgres://preflight/db",
    })).toEqual({
      migration: "postgres://migrator/db",
      hardeningAdmin: "postgres://admin/db",
      backup: "postgres://backup/db",
      preflight: "postgres://preflight/db",
    });
  });

  it("requires an explicit admin URL for 0115", () => {
    expect(() => requireHardeningAdminUrl(undefined)).toThrow("DEPLOYMENT_ADMIN_DATABASE_URL");
    expect(requireHardeningAdminUrl("postgres://admin/db")).toBe("postgres://admin/db");
  });

  it("routes cross-tenant legacy settlement through the deployment admin", () => {
    expect(requiresPrivilegedMigration("0119_queue_settlement_state.sql")).toBe(true);
    expect(requiresPrivilegedMigration("0118_queue_claim_broker.sql")).toBe(true);
    expect(requiresPrivilegedMigration("0115_runtime_role_hardening.sql")).toBe(true);
    expect(requiresPrivilegedMigration("0117_provider_budget_precision.sql")).toBe(false);
  });

  it("requires a privileged backup URL unless the dev-only skip is explicit", () => {
    expect(() => resolveBackupDatabaseUrl({
      MIGRATION_DATABASE_URL: "postgres://migrator/db",
      DATABASE_URL: "postgres://runtime/db",
    })).toThrow("BACKUP_DATABASE_URL");
    expect(resolveBackupDatabaseUrl({ SKIP_DB_BACKUP: "1" })).toBeUndefined();
    expect(resolveBackupDatabaseUrl({ BACKUP_DATABASE_URL: "postgres://backup/db" }))
      .toBe("postgres://backup/db");
  });

  it("requires an explicit privileged preflight URL", () => {
    expect(() => requirePreflightDatabaseUrl(undefined)).toThrow("PREFLIGHT_DATABASE_URL");
    expect(requirePreflightDatabaseUrl("postgres://preflight/db")).toBe("postgres://preflight/db");
  });

  it("rejects a preflight role that would see zero rows under FORCE RLS", () => {
    expect(() => assertPrivilegedPreflightRole({ superuser: false, bypassrls: false }))
      .toThrow("superuser or BYPASSRLS");
    expect(() => assertPrivilegedPreflightRole({ superuser: true, bypassrls: false })).not.toThrow();
    expect(() => assertPrivilegedPreflightRole({ superuser: false, bypassrls: true })).not.toThrow();
  });
});

describe("migration journal integrity", () => {
  it("accepts matching checksums and migrations that are not applied yet", () => {
    expect(() => assertAppliedMigrationChecksums(
      new Map([["0001_existing.sql", "abc123"]]),
      [
        { name: "0001_existing.sql", content: "existing" },
        { name: "0002_pending.sql", content: "pending" },
      ],
      (content) => content === "existing" ? "abc123" : "different",
    )).not.toThrow();
  });

  it("rejects an applied migration whose file content changed", () => {
    expect(() => assertAppliedMigrationChecksums(
      new Map([["0001_existing.sql", "original"]]),
      [{ name: "0001_existing.sql", content: "edited" }],
      () => "edited",
    )).toThrow(/checksum mismatch.*0001_existing\.sql/);
  });
});

describe("destructive migration preflight", () => {
  it("counts runs and jobs in a read-only transaction and always rolls back", async () => {
    const { client, queries } = queryClient((sql) => {
      if (sql.includes("to_regclass")) return [{ runs: "runs", jobs: "jobs" }];
      if (sql.includes("FROM runs")) return [{ count: "0" }];
      if (sql.includes("FROM jobs")) return [{ count: "0" }];
      return [];
    });

    await assertNoActiveWork(client);

    expect(queries[0]).toBe("BEGIN READ ONLY");
    expect(queries.at(-1)).toBe("ROLLBACK");
    expect(queries).toContain(
      "SELECT count(*)::text AS count FROM runs WHERE status IN ('queued', 'running', 'paused')",
    );
    expect(queries).toContain(
      "SELECT count(*)::text AS count FROM jobs WHERE status IN ('queued', 'running', 'paused')",
    );
  });

  it("aborts on active jobs and rolls back without masking the primary error", async () => {
    const { client, queries } = queryClient((sql) => {
      if (sql.includes("to_regclass")) return [{ runs: "runs", jobs: "jobs" }];
      if (sql.includes("FROM runs")) return [{ count: "0" }];
      if (sql.includes("FROM jobs")) return [{ count: "2" }];
      if (sql === "ROLLBACK") throw new Error("rollback failed");
      return [];
    });

    await expect(assertNoActiveWork(client)).rejects.toThrow("Active runs/jobs detected");
    expect(queries.at(-1)).toBe("ROLLBACK");
  });

  it("fails closed when a count result is missing or malformed", async () => {
    const { client } = queryClient((sql) => {
      if (sql.includes("to_regclass")) return [{ runs: "runs", jobs: "jobs" }];
      if (sql.includes("FROM runs")) return [{ count: "not-a-number" }];
      if (sql.includes("FROM jobs")) return [{ count: "0" }];
      return [];
    });

    await expect(assertNoActiveWork(client)).rejects.toThrow("preflight count");
  });
});
