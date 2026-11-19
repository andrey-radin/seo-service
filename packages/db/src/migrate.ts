import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Client } from "pg";
import { defaultDotEnvPaths, loadDotEnv } from "@seo/shared";

/**
 * Единый миграционный runner (ТЗ §5.9, §23.6, §23.10).
 * - advisory-lock (42424242, 1): параллельный запуск невозможен;
 * - pre-flight для деструктивных миграций: нет активных runs/jobs;
 * - авто-бэкап pg_dump перед применением (SKIP_DB_BACKUP=1 только для dev);
 * - каждая миграция — в транзакции, журнал schema_migrations.
 */

const ADVISORY_KEY = 42424242;
const ADVISORY_ID = 1;
const MIGRATIONS_DIR = resolve(import.meta.dirname, "../migrations");

const DESTRUCTIVE_MARKER = "-- destructive: true";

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

async function appliedMigrations(client: Client): Promise<Set<string>> {
  const result = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
  return new Set(result.rows.map((row) => row.name));
}

async function assertNoActiveWork(client: Client): Promise<void> {
  const runsExists = await client.query<{ reg: string | null }>(
    "SELECT to_regclass('public.runs')::text AS reg",
  );
  if (!runsExists.rows[0]?.reg) return;

  const activeRuns = await client.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM runs WHERE status IN ('queued', 'running', 'paused')",
  );
  const activeJobs = await client.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM jobs WHERE status IN ('queued', 'running', 'paused')",
  );
  if (Number(activeRuns.rows[0]?.count ?? 0) > 0 || Number(activeJobs.rows[0]?.count ?? 0) > 0) {
    throw new Error("Active runs/jobs detected, abort migration");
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

async function main(): Promise<void> {
  loadDotEnv(defaultDotEnvPaths());
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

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
    const pending = files.filter((file) => !applied.has(file));
    if (pending.length === 0) {
      log("no pending migrations");
      return;
    }

    const destructive = pending.filter((file) =>
      readFileSync(join(MIGRATIONS_DIR, file), "utf8").includes(DESTRUCTIVE_MARKER),
    );
    if (destructive.length > 0) {
      log(`destructive migrations pending: ${destructive.join(", ")}`);
      await assertNoActiveWork(client);
    }

    await backupDatabase(databaseUrl);

    for (const file of pending) {
      const sqlText = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      log(`applying ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sqlText);
        await client.query(
          "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
          [file, checksum(sqlText)],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        const message = error instanceof Error ? error.message : "unknown error";
        throw new Error(`Migration ${file} failed: ${message}`);
      }
    }
    log(`done: ${pending.length} migration(s) applied`);
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock($1, $2)", [ADVISORY_KEY, ADVISORY_ID]).catch(() => undefined);
    }
    await client.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`[migrate] fatal: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
