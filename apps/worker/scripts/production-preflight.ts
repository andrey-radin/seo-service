/**
 * Read-only production preflight. It never prints environment values, database
 * URLs, response bodies, provider credentials, or raw dependency errors.
 *
 * Run from the repository root:
 *   pnpm --filter @seo/worker exec tsx scripts/production-preflight.ts [--json]
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createDb, type PoolClient } from "@seo/db";
import { defaultDotEnvPaths, loadDotEnv } from "@seo/shared";

const execFileAsync = promisify(execFile);
const DEFAULT_BACKUP_MAX_AGE_HOURS = 24;
const DEFAULT_HEARTBEAT_STALE_SECONDS = 150;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DATABASE_TIMEOUT_MS = 5_000;
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export type PreflightStatus = "pass" | "warn" | "fail";

export interface PreflightCheck {
  name: string;
  status: PreflightStatus;
  detail: string;
}

export interface PreflightReport {
  ok: boolean;
  checks: PreflightCheck[];
}

export interface DatabaseSession {
  query<T>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
  end(): Promise<void>;
}

export interface PreflightDependencies {
  now(): Date;
  fileExists(path: string): Promise<boolean>;
  connectDatabase(url: string): Promise<DatabaseSession>;
  fetch: typeof fetch;
  resticSnapshots(): Promise<unknown>;
}

export interface PreflightOptions {
  cwd?: string;
  maxBackupAgeHours?: number;
  heartbeatStaleSeconds?: number;
  requestTimeoutMs?: number;
}

interface RoleRow {
  superuser: boolean;
  bypassrls: boolean;
  createdb: boolean;
  createrole: boolean;
  replication: boolean;
  canlogin: boolean;
}

interface HeartbeatRow {
  lane: string;
  live: number;
}

const ROLE_SQL = `
  SELECT r.rolsuper AS superuser,
         r.rolbypassrls AS bypassrls,
         r.rolcreatedb AS createdb,
         r.rolcreaterole AS createrole,
         r.rolreplication AS replication,
         r.rolcanlogin AS canlogin
  FROM pg_roles r
  WHERE r.rolname = current_user
`;

const REQUIRED_ENV_KEYS = [
  "NODE_ENV",
  "APP_URL",
  "DATABASE_URL",
  "PREFLIGHT_DATABASE_URL",
  "RESTIC_REPOSITORY",
  "RESTIC_PASSWORD_FILE",
  "MASTER_KEY_PATH",
  "MASTER_KEY_VERSION",
  "BETTER_AUTH_SECRET",
  "INTERNAL_WEBHOOK_SECRET",
  "BROWSER_VOLUME_ENCRYPTED",
] as const;

function present(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function check(name: string, status: PreflightStatus, detail: string): PreflightCheck {
  return { name, status, detail };
}

function parseHttpUrl(value: string | undefined): URL | undefined {
  if (!present(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error("operation timed out")), timeoutMs);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        rejectPromise(error);
      },
    );
  });
}

/** Uses the existing @seo/db pool rather than introducing another runtime dependency. */
async function defaultConnectDatabase(url: string): Promise<DatabaseSession> {
  const handle = createDb(url, { max: 1 });
  let client: PoolClient;
  try {
    client = await withTimeout(handle.pool.connect(), DATABASE_TIMEOUT_MS);
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }

  let released = false;
  let timeoutConfigured = false;
  return {
    async query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }> {
      try {
        if (!timeoutConfigured) {
          await client.query("SET statement_timeout = '5s'");
          timeoutConfigured = true;
        }
        const result = await withTimeout(client.query(sql, values), DATABASE_TIMEOUT_MS + 1_000);
        return result as { rows: T[] };
      } catch (error) {
        if (!released) {
          client.release(error instanceof Error ? error : new Error("database query failed"));
          released = true;
        }
        throw error;
      }
    },
    async end() {
      if (!released) {
        client.release();
        released = true;
      }
      await handle.close();
    },
  };
}

export function createDefaultDependencies(
  env: NodeJS.ProcessEnv,
  cwd = REPO_ROOT,
): PreflightDependencies {
  return {
    now: () => new Date(),
    fileExists: defaultFileExists,
    connectDatabase: defaultConnectDatabase,
    fetch: globalThis.fetch,
    resticSnapshots: async () => {
      if (!present(env.RESTIC_REPOSITORY) || !present(env.RESTIC_PASSWORD_FILE)) {
        throw new Error("restic environment is incomplete");
      }
      const result = await execFileAsync(
        "restic",
        ["snapshots", "--tag", "seo-service", "--latest", "1", "--json"],
        {
          cwd,
          env: {
            ...env,
            RESTIC_REPOSITORY: env.RESTIC_REPOSITORY,
            RESTIC_PASSWORD_FILE: env.RESTIC_PASSWORD_FILE,
          },
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        },
      );
      return JSON.parse(result.stdout) as unknown;
    },
  };
}

function runtimeRoleIsSafe(role: RoleRow): boolean {
  return role.canlogin
    && !role.superuser
    && !role.bypassrls
    && !role.createdb
    && !role.createrole
    && !role.replication;
}

function preflightRoleIsSafe(role: RoleRow): boolean {
  return role.canlogin && (role.superuser || role.bypassrls);
}

async function probeRuntimeDatabase(
  url: string | undefined,
  staleSeconds: number,
  deps: PreflightDependencies,
): Promise<PreflightCheck[]> {
  if (!present(url)) return [check("db:runtime", "fail", "DATABASE_URL is not configured")];

  let session: DatabaseSession;
  try {
    session = await deps.connectDatabase(url);
  } catch {
    return [check("db:runtime", "fail", "connection unavailable")];
  }

  try {
    await session.query("BEGIN READ ONLY");
    const roleResult = await session.query<RoleRow>(ROLE_SQL);
    const role = roleResult.rows[0];
    if (!role) return [check("db:runtime_role", "fail", "current database role was not resolved")];

    const heartbeatResult = await session.query<HeartbeatRow>(`
      SELECT lane, count(*)::int AS live
      FROM worker_heartbeats
      WHERE last_seen_at >= now() - make_interval(secs => $1)
      GROUP BY lane
    `, [staleSeconds]);
    await session.query("ROLLBACK");

    const liveLanes = new Set(
      heartbeatResult.rows
        .filter((row) => Number.isSafeInteger(row.live) && row.live > 0)
        .map((row) => row.lane),
    );
    return [
      check(
        "db:runtime_role",
        runtimeRoleIsSafe(role) ? "pass" : "fail",
        runtimeRoleIsSafe(role)
          ? "runtime role is LOGIN with no privileged role attributes"
          : "runtime role must be LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION",
      ),
      check("heartbeat:service", liveLanes.has("service") ? "pass" : "fail",
        liveLanes.has("service") ? "fresh service worker heartbeat is present" : "no fresh service worker heartbeat"),
      check("heartbeat:browser", liveLanes.has("browser") ? "pass" : "fail",
        liveLanes.has("browser") ? "fresh browser worker heartbeat is present" : "no fresh browser worker heartbeat"),
    ];
  } catch {
    return [check("db:runtime", "fail", "read-only role/heartbeat query failed")];
  } finally {
    await session.end().catch(() => undefined);
  }
}

async function probePreflightDatabase(
  url: string | undefined,
  deps: PreflightDependencies,
): Promise<PreflightCheck> {
  if (!present(url)) return check("db:preflight", "fail", "PREFLIGHT_DATABASE_URL is not configured");

  let session: DatabaseSession;
  try {
    session = await deps.connectDatabase(url);
  } catch {
    return check("db:preflight", "fail", "connection unavailable");
  }

  try {
    await session.query("BEGIN READ ONLY");
    const roleResult = await session.query<RoleRow>(ROLE_SQL);
    await session.query("ROLLBACK");
    const role = roleResult.rows[0];
    if (!role) return check("db:preflight_role", "fail", "current database role was not resolved");
    return check(
      "db:preflight_role",
      preflightRoleIsSafe(role) ? "pass" : "fail",
      preflightRoleIsSafe(role)
        ? "preflight role is LOGIN SUPERUSER or BYPASSRLS"
        : "preflight role must be LOGIN SUPERUSER or BYPASSRLS",
    );
  } catch {
    return check("db:preflight", "fail", "read-only role query failed");
  } finally {
    await session.end().catch(() => undefined);
  }
}

async function probeHttp(
  name: string,
  url: URL,
  deps: PreflightDependencies,
  timeoutMs: number,
): Promise<PreflightCheck> {
  try {
    const response = await deps.fetch(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return check(name, "fail", `endpoint returned HTTP ${response.status}`);
    const body = await response.json() as { status?: unknown };
    return body.status === "ok"
      ? check(name, "pass", "endpoint is ready")
      : check(name, "fail", "endpoint did not report status=ok");
  } catch {
    return check(name, "fail", "endpoint unavailable, timed out, or returned invalid JSON");
  }
}

async function probeBackup(
  env: NodeJS.ProcessEnv,
  options: PreflightOptions,
  deps: PreflightDependencies,
): Promise<PreflightCheck[]> {
  const passwordFile = present(env.RESTIC_PASSWORD_FILE)
    ? resolve(options.cwd ?? process.cwd(), env.RESTIC_PASSWORD_FILE)
    : undefined;
  const credentials = passwordFile !== undefined && await deps.fileExists(passwordFile);
  const results = [check(
    "backup:credentials",
    credentials ? "pass" : "fail",
    credentials ? "restic password file is readable" : "restic password file is missing or unreadable",
  )];
  if (!credentials || !present(env.RESTIC_REPOSITORY)) {
    results.push(check("backup:latest", "fail", "backup freshness cannot be checked"));
    return results;
  }

  try {
    const snapshots = await deps.resticSnapshots();
    if (!Array.isArray(snapshots) || snapshots.length === 0) {
      return [...results, check("backup:latest", "fail", "no seo-service snapshot found")];
    }
    const times = snapshots.map((snapshot) => {
      if (!snapshot || typeof snapshot !== "object" || !("time" in snapshot)) return Number.NaN;
      return Date.parse(String(snapshot.time));
    });
    if (times.some((time) => !Number.isFinite(time))) {
      return [...results, check("backup:latest", "fail", "snapshot timestamp is invalid")];
    }
    const latest = Math.max(...times);
    const ageHours = (deps.now().getTime() - latest) / 3_600_000;
    if (ageHours < -5 / 60) {
      return [...results, check("backup:latest", "fail", "latest snapshot timestamp is in the future")];
    }
    const maxAge = options.maxBackupAgeHours ?? DEFAULT_BACKUP_MAX_AGE_HOURS;
    return [...results, check(
      "backup:latest",
      ageHours <= maxAge ? "pass" : "fail",
      ageHours <= maxAge
        ? `latest snapshot age ${ageHours.toFixed(1)}h (limit ${maxAge}h)`
        : `latest snapshot age ${ageHours.toFixed(1)}h exceeds ${maxAge}h`,
    )];
  } catch {
    return [...results, check("backup:latest", "fail", "repository unavailable or snapshot list unreadable")];
  }
}

function pairedSetting(values: Array<string | undefined>): "complete" | "partial" | "disabled" {
  const count = values.filter(present).length;
  return count === 0 ? "disabled" : count === values.length ? "complete" : "partial";
}

async function probeIntegrations(
  env: NodeJS.ProcessEnv,
  options: PreflightOptions,
  deps: PreflightDependencies,
): Promise<PreflightCheck[]> {
  const results: PreflightCheck[] = [];
  const cwd = options.cwd ?? REPO_ROOT;

  const wordstatApi = pairedSetting([
    env.YANDEX_CLOUD_WORDSTAT_API_KEY,
    env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID,
  ]);
  if (wordstatApi === "partial") {
    results.push(check("integration:wordstat", "fail", "Cloud Wordstat key and folder ID must be configured together"));
  } else if (wordstatApi === "complete") {
    results.push(check("integration:wordstat", "pass", "Cloud Wordstat credentials are configured"));
  } else {
    const sessionPaths = [env.WORDSTAT_COOKIES_PATH, env.WORDSTAT_STORAGE_STATE_PATH].filter(present);
    if (sessionPaths.length === 0) {
      results.push(check("integration:wordstat", "warn", "disabled: no Cloud credentials or browser session file"));
    } else {
      const readable = (await Promise.all(sessionPaths.map((path) => deps.fileExists(resolve(cwd, path))))).every(Boolean);
      results.push(check(
        "integration:wordstat",
        readable ? "pass" : "fail",
        readable ? "browser session file is readable" : "configured browser session file is missing or unreadable",
      ));
    }
  }

  const metrika = pairedSetting([env.METRIKA_OAUTH_TOKEN, env.METRIKA_COUNTER_ID]);
  results.push(check(
    "integration:metrika",
    metrika === "complete" ? "pass" : "fail",
    metrika === "partial"
      ? "OAuth token and counter ID must be configured together"
      : metrika === "disabled" ? "disabled: no Metrika credentials" : "Metrika credentials are configured",
  ));
  if (metrika === "disabled") results[results.length - 1]!.status = "warn";

  const webmaster = pairedSetting([
    env.YANDEX_WEBMASTER_TOKEN,
    env.YANDEX_WEBMASTER_USER_ID,
    env.YANDEX_WEBMASTER_HOST_ID,
  ]);
  results.push(check(
    "integration:webmaster",
    webmaster === "complete" ? "pass" : "fail",
    webmaster === "partial"
      ? "token, user ID, and host ID must be configured together"
      : webmaster === "disabled" ? "disabled: no Webmaster credentials" : "Webmaster credentials are configured",
  ));
  if (webmaster === "disabled") results[results.length - 1]!.status = "warn";

  const gscSite = present(env.GSC_SITE_URL);
  const gscAccess = present(env.GSC_ACCESS_TOKEN);
  const gscRefresh = present(env.GSC_REFRESH_TOKEN);
  const googleOauth = pairedSetting([env.GOOGLE_OAUTH_CLIENT_ID, env.GOOGLE_OAUTH_CLIENT_SECRET]);
  if (googleOauth === "partial") {
    results.push(check(
      "integration:gsc",
      "fail",
      "GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be configured together",
    ));
  } else if (gscRefresh && googleOauth !== "complete") {
    results.push(check(
      "integration:gsc",
      "fail",
      "GSC_REFRESH_TOKEN requires GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET",
    ));
  } else if (!gscAccess && !gscRefresh) {
    results.push(check(
      "integration:gsc",
      gscSite ? "fail" : "warn",
      gscSite ? "GSC_SITE_URL is set without GSC access or refresh credentials" : "disabled: no GSC credentials",
    ));
  } else if (!gscSite) {
    results.push(check("integration:gsc", "fail", "GSC_SITE_URL is required with GSC credentials"));
  } else {
    results.push(check(
      "integration:gsc",
      "pass",
      gscRefresh
        ? "GSC OAuth refresh credentials are configured"
        : "GSC access token is configured without refresh token",
    ));
  }

  const adapterA = present(env.LLM_BASE_URL);
  const baseUrl = parseHttpUrl(env.LLM_BASE_URL ?? env.OPENCODE_GO_BASE_URL ?? "http://127.0.0.1:4096");
  const model = env.LLM_MODEL ?? env.OPENCODE_GO_MODEL ?? "opencode-go/default";
  const budget = Number(env.LLM_MONTHLY_BUDGET_USD ?? "10");
  if (!baseUrl || !present(model) || !Number.isFinite(budget) || budget < 0) {
    results.push(check("integration:llm", "fail", "invalid LLM URL, model, or monthly budget"));
  } else if (budget === 0) {
    results.push(check("integration:llm", "warn", "LLM monthly budget is zero"));
  } else if (!isLoopback(baseUrl.hostname) && !present(env.LLM_API_KEY)) {
    results.push(check("integration:llm", "warn", "remote LLM endpoint has no API key configured"));
  } else {
    results.push(check(
      "integration:llm",
      "pass",
      adapterA ? "OpenAI-compatible adapter is configured" : "opencode_go adapter is configured",
    ));
  }

  return results;
}

export async function runProductionPreflight(
  env: NodeJS.ProcessEnv = process.env,
  deps: PreflightDependencies = createDefaultDependencies(env),
  options: PreflightOptions = {},
): Promise<PreflightReport> {
  const cwd = options.cwd ?? REPO_ROOT;
  const checks: PreflightCheck[] = [];
  const missing = REQUIRED_ENV_KEYS.filter((key) => !present(env[key]));
  checks.push(check(
    "env:required",
    missing.length === 0 ? "pass" : "fail",
    missing.length === 0 ? "required environment keys are present" : `missing or empty: ${missing.join(", ")}`,
  ));
  checks.push(check("env:node", env.NODE_ENV === "production" ? "pass" : "fail", "NODE_ENV must be production"));

  const appUrl = parseHttpUrl(env.APP_URL);
  checks.push(check("http:app_url", appUrl ? "pass" : "fail", "APP_URL must be an HTTP(S) URL without embedded credentials"));

  const masterKeyPath = present(env.MASTER_KEY_PATH) ? resolve(cwd, env.MASTER_KEY_PATH) : undefined;
  const masterKeyReadable = masterKeyPath !== undefined && await deps.fileExists(masterKeyPath);
  checks.push(check(
    "master_key",
    masterKeyReadable ? "pass" : "fail",
    masterKeyReadable ? "master key file is readable" : "master key file is missing or unreadable",
  ));

  const encryptedValues = new Set(["1", "true"]);
  checks.push(check(
    "browser:encrypted_volume",
    encryptedValues.has(env.BROWSER_VOLUME_ENCRYPTED?.trim().toLowerCase() ?? "")
      ? "pass"
      : "fail",
    "BROWSER_VOLUME_ENCRYPTED must affirm encryption of the browser profile volume",
  ));

  checks.push(...await probeRuntimeDatabase(
    env.DATABASE_URL,
    options.heartbeatStaleSeconds ?? DEFAULT_HEARTBEAT_STALE_SECONDS,
    deps,
  ));
  checks.push(await probePreflightDatabase(env.PREFLIGHT_DATABASE_URL, deps));

  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (appUrl) {
    checks.push(await probeHttp("http:healthz", new URL("/api/healthz", appUrl), deps, timeoutMs));
    checks.push(await probeHttp("http:readyz", new URL("/api/readyz", appUrl), deps, timeoutMs));
  } else {
    checks.push(check("http:healthz", "fail", "APP_URL is invalid"));
    checks.push(check("http:readyz", "fail", "APP_URL is invalid"));
  }

  checks.push(...await probeBackup(env, options, deps));
  checks.push(...await probeIntegrations(env, options, deps));

  return { ok: checks.every((entry) => entry.status !== "fail"), checks };
}

export function formatPreflightReport(report: PreflightReport, json = false): string {
  if (json) return `${JSON.stringify(report, null, 2)}\n`;
  return report.checks.map((entry) => {
    const marker = entry.status === "pass" ? "PASS" : entry.status === "warn" ? "WARN" : "FAIL";
    return `${marker} ${entry.name}: ${entry.detail}`;
  }).join("\n") + "\n";
}

export function preflightExitCode(report: PreflightReport): number {
  return report.ok ? 0 : 1;
}

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function positiveNumber(name: string, fallback: number): number {
  const raw = argument(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`invalid --${name}`);
  return value;
}

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    process.stdout.write(
      "Usage: tsx scripts/production-preflight.ts [--json] [--max-backup-age-hours N] "
      + "[--heartbeat-stale-seconds N] [--request-timeout-ms N]\n",
    );
    return;
  }
  loadDotEnv(defaultDotEnvPaths());
  const options: PreflightOptions = {
    maxBackupAgeHours: positiveNumber("max-backup-age-hours", DEFAULT_BACKUP_MAX_AGE_HOURS),
    heartbeatStaleSeconds: positiveNumber("heartbeat-stale-seconds", DEFAULT_HEARTBEAT_STALE_SECONDS),
    requestTimeoutMs: positiveNumber("request-timeout-ms", DEFAULT_REQUEST_TIMEOUT_MS),
  };
  const report = await runProductionPreflight(process.env, createDefaultDependencies(process.env), options);
  process.stdout.write(formatPreflightReport(report, process.argv.includes("--json")));
  process.exitCode = preflightExitCode(report);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  main().catch(() => {
    // Never stringify arbitrary errors: database/restic errors may contain credentials.
    process.stderr.write("FAIL preflight:internal: invalid arguments or unexpected preflight failure\n");
    process.exitCode = 1;
  });
}
