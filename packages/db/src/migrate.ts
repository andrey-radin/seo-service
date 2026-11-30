import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { defaultDotEnvPaths, loadDotEnv } from "@seo/shared";

/**
 * Единый миграционный runner (ТЗ §5.9, §23.6, §23.10).
 * - advisory-lock (42424242, 1): параллельный запуск невозможен;
 * - pre-flight для деструктивных миграций: отдельный privileged read-only client;
 * - авто-бэкап pg_dump перед применением (BACKUP_DATABASE_URL, SKIP только dev);
 * - каждая миграция — в транзакции, журнал schema_migrations;
 * - 0115 применяется один раз короткоживущим admin-подключением.
 */

const ADVISORY_KEY = 42424242;
const ADVISORY_ID = 1;
const MIGRATIONS_DIR = resolve(import.meta.dirname, "../migrations");
const RLS_VERIFIER_PATH = resolve(import.meta.dirname, "../../../infra/sql/verify-rls.sql");

const DESTRUCTIVE_MARKER = "-- destructive: true";
const HARDENING_MIGRATION = "0115_runtime_role_hardening.sql";
const QUEUE_BROKER_MIGRATION = "0118_queue_claim_broker.sql";
const LEGACY_QUEUE_SETTLEMENT_MIGRATION = "0119_queue_settlement_state.sql";
const RUN_CANCEL_MIGRATION = "0120_queue_run_cancel_state.sql";
const QUEUE_RECLAIM_BROKER_MIGRATION = "0121_queue_reclaim_broker.sql";
const QUEUE_RECLAIM_BROKER_FIX_MIGRATION = "0122_queue_reclaim_broker_fix.sql";
const QUEUE_RECLAIM_BROKER_QUALIFICATION_MIGRATION = "0123_queue_reclaim_broker_qualification.sql";
const PRIVILEGED_MIGRATIONS = new Set([
  HARDENING_MIGRATION,
  QUEUE_BROKER_MIGRATION,
  LEGACY_QUEUE_SETTLEMENT_MIGRATION,
  RUN_CANCEL_MIGRATION,
  QUEUE_RECLAIM_BROKER_MIGRATION,
  QUEUE_RECLAIM_BROKER_FIX_MIGRATION,
  QUEUE_RECLAIM_BROKER_QUALIFICATION_MIGRATION,
]);

export function requiresPrivilegedMigration(file: string): boolean {
  return PRIVILEGED_MIGRATIONS.has(file);
}

export interface MigrationUrls {
  migration: string;
  hardeningAdmin?: string;
  backup?: string;
  preflight?: string;
}

/** Runtime DATABASE_URL is deliberately never a migration/backup fallback. */
export function resolveMigrationUrls(env: NodeJS.ProcessEnv = process.env): MigrationUrls {
  const migration = env.MIGRATION_DATABASE_URL;
  if (!migration) {
    throw new Error("MIGRATION_DATABASE_URL is required; DATABASE_URL is runtime-only");
  }
  return {
    migration,
    hardeningAdmin: env.DEPLOYMENT_ADMIN_DATABASE_URL,
    backup: env.BACKUP_DATABASE_URL,
    preflight: env.PREFLIGHT_DATABASE_URL,
  };
}

export function requireHardeningAdminUrl(value: string | undefined): string {
  if (!value) {
    throw new Error("DEPLOYMENT_ADMIN_DATABASE_URL is required to apply privileged migrations as postgres/superuser admin");
  }
  return value;
}

export function resolveBackupDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.SKIP_DB_BACKUP === "1") return undefined;
  const backup = env.BACKUP_DATABASE_URL;
  if (!backup) {
    throw new Error("BACKUP_DATABASE_URL is required for pg_dump (admin/BYPASSRLS), or SKIP_DB_BACKUP=1 for dev");
  }
  return backup;
}

export function requirePreflightDatabaseUrl(value: string | undefined): string {
  if (!value) {
    throw new Error("PREFLIGHT_DATABASE_URL is required for destructive-migration checks (admin/BYPASSRLS)");
  }
  return value;
}

export interface PreflightRole {
  superuser: boolean;
  bypassrls: boolean;
}

export function assertPrivilegedPreflightRole(role: PreflightRole): void {
  if (!role.superuser && !role.bypassrls) {
    throw new Error("PREFLIGHT_DATABASE_URL must use a superuser or BYPASSRLS role; FORCE RLS can hide active runs");
  }
}

export interface PreflightClient {
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

function log(message: string): void {
  process.stdout.write(`[migrate] ${message}\n`);
}

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b, "en"));
}

async function ensureJournal(client: Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now(),
      checksum text NOT NULL
    )
  `);
}

async function appliedMigrations(client: Client): Promise<Map<string, string>> {
  const result = await client.query<{ name: string; checksum: string }>(
    "SELECT name, checksum FROM schema_migrations",
  );
  return new Map(result.rows.map((row) => [row.name, row.checksum]));
}

export async function assertNoActiveWork(client: PreflightClient): Promise<void> {
  // This client must use PREFLIGHT_DATABASE_URL, not the NOBYPASSRLS migration
  // owner. READ ONLY also prevents a misconfigured preflight from mutating data.
  await client.query("BEGIN READ ONLY");
  try {
    const tables = await client.query<{ runs: string | null; jobs: string | null }>(
      "SELECT to_regclass('public.runs')::text AS runs, to_regclass('public.jobs')::text AS jobs",
    );
    let activeRuns = 0;
    let activeJobs = 0;
    const activeCount = async (table: "runs" | "jobs"): Promise<number> => {
      const result = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${table} WHERE status IN ('queued', 'running', 'paused')`,
      );
      const raw = result.rows[0]?.count;
      const count = Number(raw);
      if (raw === undefined || !Number.isSafeInteger(count) || count < 0) {
        throw new Error(`Invalid preflight count for ${table}`);
      }
      return count;
    };
    if (tables.rows[0]?.runs) activeRuns = await activeCount("runs");
    if (tables.rows[0]?.jobs) activeJobs = await activeCount("jobs");
    if (activeRuns > 0 || activeJobs > 0) {
      throw new Error("Active runs/jobs detected, abort migration");
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  await client.query("ROLLBACK");
}

async function runPreflight(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl, application_name: "seo-migrate-preflight" });
  try {
    await client.connect();
    const identity = await client.query<PreflightRole & { role: string }>(`
      SELECT r.rolsuper AS superuser, r.rolbypassrls AS bypassrls, current_user AS role
      FROM pg_roles r WHERE r.rolname = current_user
    `);
    const role = identity.rows[0];
    if (!role) throw new Error("PREFLIGHT_DATABASE_URL did not resolve to a PostgreSQL role");
    assertPrivilegedPreflightRole(role);
    await assertNoActiveWork(client);
  } finally {
    await client.end();
  }
}

/**
 * pg_dump/pg_restore не всегда в PATH (особенно на Windows, где PostgreSQL
 * ставится в Program Files). PG_BIN задаёт каталог с клиентскими утилитами;
 * без него — стандартный путь установки на Windows, иначе просто "pg_dump".
 */
function pgTool(name: string): string {
  const binDir = process.env.PG_BIN;
  if (binDir) return join(binDir, process.platform === "win32" ? `${name}.exe` : name);
  if (process.platform === "win32") {
    const standard = `C:\\Program Files\\PostgreSQL\\${process.env.PG_MAJOR ?? "18"}\\bin\\${name}.exe`;
    if (existsSync(standard)) return standard;
  }
  return name;
}

async function backupDatabase(databaseUrl: string): Promise<void> {
  if (process.env.SKIP_DB_BACKUP === "1") {
    log("WARNING: SKIP_DB_BACKUP=1 — backup skipped (dev only)");
    return;
  }
  const backupDir = process.env.BACKUP_DIR ?? "./data/backups";
  mkdirSync(backupDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = join(backupDir, `pre-migrate-${timestamp}.dump`);

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(pgTool("pg_dump"), ["--format=custom", `--file=${target}`, databaseUrl], {
      stdio: ["ignore", "inherit", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      rejectPromise(
        new Error(
          `pg_dump failed to start (${error.message}). Install PostgreSQL client tools or set SKIP_DB_BACKUP=1 for dev.`,
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0) {
        log(`backup written: ${target}`);
        resolvePromise();
      } else {
        rejectPromise(new Error(`pg_dump exited with code ${code}: ${stderr.slice(0, 1500)}`));
      }
    });
  });
}

function checksum(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export interface PendingMigration {
  file: string;
  sqlText: string;
}

type MigrationClient = Pick<Client, "connect" | "end" | "query">;

/** Apply one migration and its journal entry on the same connection. */
export async function applyMigration(
  client: MigrationClient,
  file: string,
  sqlText: string,
  privilegedAdminUrl?: string,
  createAdminClient: (connectionString: string) => MigrationClient = (connectionString) =>
    new Client({ connectionString, application_name: "seo-migrate-hardening-admin" }),
): Promise<void> {
  let migrationClient = client;
  if (requiresPrivilegedMigration(file)) {
    migrationClient = createAdminClient(requireHardeningAdminUrl(privilegedAdminUrl));
    await migrationClient.connect();
  }
  try {
    await migrationClient.query("BEGIN");
    try {
      await migrationClient.query(
        "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
        [file, checksum(sqlText)],
      );
      await migrationClient.query(sqlText);
      await migrationClient.query("COMMIT");
    } catch (error) {
      await migrationClient.query("ROLLBACK").catch(() => undefined);
      const message = error instanceof Error ? error.message : "unknown error";
      throw new Error(`Migration ${file} failed: ${message}`);
    }
  } finally {
    if (migrationClient !== client) await migrationClient.end().catch(() => undefined);
  }
}

export async function applyPendingMigrations(
  client: MigrationClient,
  pending: readonly PendingMigration[],
  privilegedAdminUrl?: string,
  createAdminClient?: (connectionString: string) => MigrationClient,
): Promise<void> {
  for (const migration of pending) {
    log(`applying ${migration.file}`);
    await applyMigration(client, migration.file, migration.sqlText, privilegedAdminUrl, createAdminClient);
  }
}

export function assertAppliedMigrationChecksums(
  applied: ReadonlyMap<string, string>,
  migrations: ReadonlyArray<{ name: string; content: string }>,
  digest: (content: string) => string = checksum,
): void {
  for (const migration of migrations) {
    const stored = applied.get(migration.name);
    if (stored === undefined) continue;
    const actual = digest(migration.content);
    if (stored !== actual) {
      throw new Error(`Migration checksum mismatch for ${migration.name}; restore the originally applied file`);
    }
  }
}

async function runRlsVerifier(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl, application_name: "seo-migrate-rls-verify" });
  try {
    await client.connect();
    const identity = await client.query<{ rolsuper: boolean }>(
      "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
    );
    if (!identity.rows[0]?.rolsuper) {
      throw new Error("DEPLOYMENT_ADMIN_DATABASE_URL must use a superuser for post-migration RLS verification");
    }
    const result = await client.query<{ issue: string; object: string; detail: string }>(
      readFileSync(RLS_VERIFIER_PATH, "utf8"),
    );
    if (result.rows.length > 0) {
      const issues = result.rows.map((row) => `${row.issue}: ${row.object} — ${row.detail}`).join("; ");
      throw new Error(`RLS verification failed: ${issues}`);
    }
    log("RLS verification passed");
  } finally {
    await client.end();
  }
}

export async function main(): Promise<void> {
  loadDotEnv(defaultDotEnvPaths());
  const urls = resolveMigrationUrls();
  const databaseUrl = urls.migration;

  const files = migrationFiles();
  if (files.length === 0) {
    throw new Error(`No migrations found in ${MIGRATIONS_DIR}`);
  }

  const client = new Client({ connectionString: databaseUrl, application_name: "seo-migrate" });
  await client.connect();
  let locked = false;

  try {
    const lock = await client.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_lock($1, $2) AS ok",
      [ADVISORY_KEY, ADVISORY_ID],
    );
    if (!lock.rows[0]?.ok) {
      throw new Error("Migration already in progress, abort");
    }
    locked = true;

    await ensureJournal(client);
    const applied = await appliedMigrations(client);
    assertAppliedMigrationChecksums(applied, files.map((file) => ({
      name: file,
      content: readFileSync(join(MIGRATIONS_DIR, file), "utf8"),
    })));
    const pending = files.filter((file) => !applied.has(file));
    if (pending.length === 0) {
      log("no pending migrations");
    } else {
      if (applied.has(HARDENING_MIGRATION)) {
        const identity = await client.query<{ role: string }>("SELECT current_user AS role");
        if (identity.rows[0]?.role !== "seo_migrator") {
          throw new Error("Runtime role hardening is applied; set MIGRATION_DATABASE_URL to the seo_migrator role");
        }
      }

      const hardeningAdminUrl = pending.some((file) => PRIVILEGED_MIGRATIONS.has(file))
        ? requireHardeningAdminUrl(urls.hardeningAdmin)
        : undefined;

      const destructive = pending.filter((file) =>
        readFileSync(join(MIGRATIONS_DIR, file), "utf8").includes(DESTRUCTIVE_MARKER),
      );
      if (destructive.length > 0) {
        log(`destructive migrations pending: ${destructive.join(", ")}`);
        await runPreflight(requirePreflightDatabaseUrl(urls.preflight));
      }

      const backupUrl = resolveBackupDatabaseUrl();
      if (backupUrl) await backupDatabase(backupUrl);

      // Keep the advisory lock on the main connection; privileged migrations
      // and their journal entries use a short-lived deployment-admin connection.
      const pendingMigrations = pending.map((file) => ({
        file,
        sqlText: readFileSync(join(MIGRATIONS_DIR, file), "utf8"),
      }));
      await applyPendingMigrations(client, pendingMigrations, hardeningAdminUrl);
      log(`done: ${pending.length} migration(s) applied`);
    }

    if (pending.some((file) => PRIVILEGED_MIGRATIONS.has(file))
      || applied.has(HARDENING_MIGRATION) || applied.has(QUEUE_BROKER_MIGRATION)) {
      await runRlsVerifier(requireHardeningAdminUrl(urls.hardeningAdmin));
    }
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [ADVISORY_KEY, ADVISORY_ID]).catch(() => undefined);
    }
    await client.end();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error: unknown) => {
    process.stderr.write(`[migrate] fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
