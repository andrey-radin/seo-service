import { describe, expect, it } from "vitest";
import {
  formatPreflightReport,
  runProductionPreflight,
  type PreflightDependencies,
} from "./production-preflight";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const RUNTIME_SECRET = "runtime-secret-must-not-leak";
const PREFLIGHT_SECRET = "preflight-secret-must-not-leak";

function completeEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    APP_URL: "https://seo.example.com",
    DATABASE_URL: `postgres://runtime:${RUNTIME_SECRET}@db.example.com/seo_service`,
    PREFLIGHT_DATABASE_URL: `postgres://preflight:${PREFLIGHT_SECRET}@db.example.com/seo_service`,
    RESTIC_REPOSITORY: "s3:https://backup.example.com/restic",
    RESTIC_PASSWORD_FILE: "/run/secrets/restic-password",
    MASTER_KEY_PATH: "infra/keys/master.key",
    MASTER_KEY_VERSION: "1",
    BETTER_AUTH_SECRET: "b".repeat(32),
    INTERNAL_WEBHOOK_SECRET: "i".repeat(16),
    BROWSER_VOLUME_ENCRYPTED: "1",
    YANDEX_CLOUD_WORDSTAT_API_KEY: "wordstat-secret",
    YANDEX_CLOUD_WORDSTAT_FOLDER_ID: "folder",
    METRIKA_OAUTH_TOKEN: "metrika-secret",
    METRIKA_COUNTER_ID: "123",
    YANDEX_WEBMASTER_TOKEN: "webmaster-secret",
    YANDEX_WEBMASTER_USER_ID: "456",
    YANDEX_WEBMASTER_HOST_ID: "seo.example.com",
    LLM_BASE_URL: "https://llm.example.com/v1",
    LLM_MODEL: "production-model",
    LLM_API_KEY: "llm-secret",
    LLM_MONTHLY_BUDGET_USD: "10",
  };
}

interface FakeRole {
  role_name: string;
  superuser: boolean;
  bypassrls: boolean;
  createdb: boolean;
  createrole: boolean;
  replication: boolean;
  canlogin: boolean;
}

function dependencies(options: {
  runtimeRole?: Partial<FakeRole>;
  preflightRole?: Partial<FakeRole>;
  lanes?: string[];
  snapshot?: unknown;
  fetchStatus?: number;
  now?: Date;
} = {}): PreflightDependencies & { statements: string[]; urls: string[] } {
  const statements: string[] = [];
  const urls: string[] = [];
  return {
    statements,
    urls,
    now: () => options.now ?? NOW,
    fileExists: async () => true,
    resticSnapshots: async () => options.snapshot ?? [
      { id: "snapshot-1", time: "2026-11-29T10:00:00Z" },
    ],
    fetch: async (input) => {
      const url = String(input);
      const status = options.fetchStatus ?? (url.endsWith("/readyz") ? 200 : 200);
      return new Response(JSON.stringify({ status: status === 200 ? "ok" : "degraded" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
    connectDatabase: async (url) => {
      urls.push(url);
      const runtime = url.includes("runtime-secret");
      const role: FakeRole = runtime
        ? {
            role_name: "seo",
            superuser: false,
            bypassrls: false,
            createdb: false,
            createrole: false,
            replication: false,
            canlogin: true,
            ...options.runtimeRole,
          }
        : {
            role_name: "postgres",
            superuser: true,
            bypassrls: true,
            createdb: true,
            createrole: true,
            replication: true,
            canlogin: true,
            ...options.preflightRole,
          };
      return {
        async query<T>(sql: string): Promise<{ rows: T[] }> {
          statements.push(sql);
          if (sql.includes("pg_roles")) return { rows: [role as unknown as T] };
          if (sql.includes("worker_heartbeats")) {
            const lanes = options.lanes ?? ["service", "browser"];
            return { rows: lanes.map((lane) => ({ lane, live: 1 })) as unknown as T[] };
          }
          return { rows: [] };
        },
        async end() {},
      };
    },
  };
}

function result(report: Awaited<ReturnType<typeof runProductionPreflight>>, name: string) {
  const check = report.checks.find((entry) => entry.name === name);
  if (!check) throw new Error(`Missing check: ${name}`);
  return check;
}

describe("production preflight", () => {
  it("passes a complete production configuration and probes both database roles read-only", async () => {
    const deps = dependencies();
    const report = await runProductionPreflight(completeEnv(), deps);

    expect(report.ok).toBe(true);
    expect(report.checks.filter((check) => check.status === "fail")).toEqual([]);
    expect(deps.urls).toHaveLength(2);
    expect(deps.statements).toContain("BEGIN READ ONLY");
    expect(deps.statements).toContain("ROLLBACK");
    expect(deps.statements.every((sql) =>
      sql === "BEGIN READ ONLY" || sql === "ROLLBACK" || sql.trimStart().startsWith("SELECT"),
    )).toBe(true);
    expect(result(report, "heartbeat:service").status).toBe("pass");
    expect(result(report, "heartbeat:browser").status).toBe("pass");
  });

  it("reports missing required keys by name without printing any configured secret", async () => {
    const env = completeEnv();
    delete env.DATABASE_URL;
    delete env.RESTIC_REPOSITORY;
    const report = await runProductionPreflight(env, dependencies());
    const output = formatPreflightReport(report);

    expect(report.ok).toBe(false);
    expect(result(report, "env:required").detail).toContain("DATABASE_URL");
    expect(result(report, "env:required").detail).toContain("RESTIC_REPOSITORY");
    expect(output).not.toContain(RUNTIME_SECRET);
    expect(output).not.toContain(PREFLIGHT_SECRET);
    expect(output).not.toContain("wordstat-secret");
    expect(depsForOutput(report)).not.toContain(PREFLIGHT_SECRET);
  });

  it("rejects privileged runtime roles and unprivileged migration preflight roles", async () => {
    const unsafeRuntime = await runProductionPreflight(
      completeEnv(),
      dependencies({ runtimeRole: { bypassrls: true } }),
    );
    expect(result(unsafeRuntime, "db:runtime_role").status).toBe("fail");

    const unsafePreflight = await runProductionPreflight(
      completeEnv(),
      dependencies({ preflightRole: { superuser: false, bypassrls: false } }),
    );
    expect(result(unsafePreflight, "db:preflight_role").status).toBe("fail");
  });

  it("requires fresh service and browser worker heartbeats independently", async () => {
    const report = await runProductionPreflight(completeEnv(), dependencies({ lanes: ["service"] }));

    expect(result(report, "heartbeat:service").status).toBe("pass");
    expect(result(report, "heartbeat:browser").status).toBe("fail");
    expect(report.ok).toBe(false);
  });

  it("fails closed on database errors without echoing connection details", async () => {
    const deps = dependencies();
    deps.connectDatabase = async () => {
      throw new Error(`connection failed for ${PREFLIGHT_SECRET}`);
    };
    const report = await runProductionPreflight(completeEnv(), deps);
    const output = formatPreflightReport(report, true);

    expect(result(report, "db:runtime").status).toBe("fail");
    expect(result(report, "db:preflight").status).toBe("fail");
    expect(output).not.toContain(PREFLIGHT_SECRET);
    expect(output).not.toContain(RUNTIME_SECRET);
  });

  it("checks liveness and readiness HTTP status and response state", async () => {
    const healthy = await runProductionPreflight(completeEnv(), dependencies());
    expect(result(healthy, "http:healthz").status).toBe("pass");
    expect(result(healthy, "http:readyz").status).toBe("pass");

    const degraded = await runProductionPreflight(completeEnv(), dependencies({ fetchStatus: 503 }));
    expect(result(degraded, "http:healthz").status).toBe("fail");
    expect(result(degraded, "http:readyz").status).toBe("fail");
  });

  it("enforces backup freshness and rejects future or malformed snapshot timestamps", async () => {
    const fresh = await runProductionPreflight(completeEnv(), dependencies());
    expect(result(fresh, "backup:latest").status).toBe("pass");

    const stale = await runProductionPreflight(completeEnv(), dependencies({
      snapshot: [{ id: "old", time: "2026-11-28T10:00:00Z" }],
    }));
    expect(result(stale, "backup:latest").status).toBe("fail");

    const future = await runProductionPreflight(completeEnv(), dependencies({
      snapshot: [{ id: "future", time: "2026-11-29T13:00:00Z" }],
    }));
    expect(result(future, "backup:latest").status).toBe("fail");

    const malformed = await runProductionPreflight(completeEnv(), dependencies({
      snapshot: [{ id: "bad", time: "not-a-date" }],
    }));
    expect(result(malformed, "backup:latest").status).toBe("fail");
  });

  it("rejects empty repositories and unreadable restic credentials", async () => {
    const empty = await runProductionPreflight(completeEnv(), dependencies({ snapshot: [] }));
    expect(result(empty, "backup:latest").status).toBe("fail");

    const deps = dependencies();
    deps.fileExists = async (path) => !path.endsWith("restic-password");
    const unreadable = await runProductionPreflight(completeEnv(), deps);
    expect(result(unreadable, "backup:credentials").status).toBe("fail");
  });

  it("validates paired Wordstat, Metrika, and Webmaster settings", async () => {
    const env = completeEnv();
    delete env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID;
    delete env.METRIKA_COUNTER_ID;
    delete env.YANDEX_WEBMASTER_HOST_ID;
    const report = await runProductionPreflight(env, dependencies());

    expect(result(report, "integration:wordstat").status).toBe("fail");
    expect(result(report, "integration:metrika").status).toBe("fail");
    expect(result(report, "integration:webmaster").status).toBe("fail");
  });

  it("accepts an explicit Wordstat session file and warns when optional integrations are disabled", async () => {
    const env = completeEnv();
    delete env.YANDEX_CLOUD_WORDSTAT_API_KEY;
    delete env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID;
    delete env.METRIKA_OAUTH_TOKEN;
    delete env.METRIKA_COUNTER_ID;
    delete env.YANDEX_WEBMASTER_TOKEN;
    delete env.YANDEX_WEBMASTER_USER_ID;
    delete env.YANDEX_WEBMASTER_HOST_ID;
    env.WORDSTAT_STORAGE_STATE_PATH = "/run/secrets/wordstat-state.json";
    const report = await runProductionPreflight(env, dependencies());

    expect(result(report, "integration:wordstat").status).toBe("pass");
    expect(result(report, "integration:metrika").status).toBe("warn");
    expect(result(report, "integration:webmaster").status).toBe("warn");
    expect(report.ok).toBe(true);

    delete env.WORDSTAT_STORAGE_STATE_PATH;
    const disabled = await runProductionPreflight(env, dependencies());
    expect(result(disabled, "integration:wordstat").status).toBe("warn");
  });

  it("validates GSC credentials, refresh pairing, and property", async () => {
    const disabled = await runProductionPreflight(completeEnv(), dependencies());
    expect(result(disabled, "integration:gsc").status).toBe("warn");

    const siteOnly = completeEnv();
    siteOnly.GSC_SITE_URL = "https://example.com/";
    expect(result(await runProductionPreflight(siteOnly, dependencies()), "integration:gsc").status).toBe("fail");

    const partialOauth = completeEnv();
    partialOauth.GSC_SITE_URL = "https://example.com/";
    partialOauth.GSC_REFRESH_TOKEN = "refresh";
    partialOauth.GOOGLE_OAUTH_CLIENT_ID = "cid";
    expect(result(await runProductionPreflight(partialOauth, dependencies()), "integration:gsc").status).toBe("fail");

    const refresh = completeEnv();
    refresh.GSC_SITE_URL = "https://example.com/";
    refresh.GSC_REFRESH_TOKEN = "refresh";
    refresh.GOOGLE_OAUTH_CLIENT_ID = "cid";
    refresh.GOOGLE_OAUTH_CLIENT_SECRET = "secret";
    const refreshReport = await runProductionPreflight(refresh, dependencies());
    expect(result(refreshReport, "integration:gsc").status).toBe("pass");
    expect(result(refreshReport, "integration:gsc").detail).toContain("refresh");

    const access = completeEnv();
    access.GSC_SITE_URL = "https://example.com/";
    access.GSC_ACCESS_TOKEN = "access";
    const accessReport = await runProductionPreflight(access, dependencies());
    expect(result(accessReport, "integration:gsc").status).toBe("pass");
  });

  it("validates the selected LLM adapter, URL, model, and budget", async () => {
    const env = completeEnv();
    env.LLM_BASE_URL = "not-a-url";
    const invalid = await runProductionPreflight(env, dependencies());
    expect(result(invalid, "integration:llm").status).toBe("fail");

    delete env.LLM_BASE_URL;
    delete env.LLM_MODEL;
    delete env.LLM_API_KEY;
    env.OPENCODE_GO_BASE_URL = "http://127.0.0.1:4096";
    env.OPENCODE_GO_MODEL = "opencode-go/default";
    const local = await runProductionPreflight(env, dependencies());
    expect(result(local, "integration:llm").status).toBe("pass");
    expect(result(local, "integration:llm").detail).toContain("opencode_go");

    env.LLM_MONTHLY_BUDGET_USD = "0";
    const noBudget = await runProductionPreflight(env, dependencies());
    expect(result(noBudget, "integration:llm").status).toBe("warn");
  });

  it("requires an encrypted browser volume and a readable master key", async () => {
    const env = completeEnv();
    env.BROWSER_VOLUME_ENCRYPTED = "false";
    const deps = dependencies();
    deps.fileExists = async (path) => !path.endsWith("master.key");
    const report = await runProductionPreflight(env, deps);

    expect(result(report, "browser:encrypted_volume").status).toBe("fail");
    expect(result(report, "master_key").status).toBe("fail");
  });
});

function depsForOutput(report: Awaited<ReturnType<typeof runProductionPreflight>>): string {
  return formatPreflightReport(report, true);
}
