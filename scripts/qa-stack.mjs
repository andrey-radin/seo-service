import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { expect, chromium } from "@playwright/test";

// Только новый кластер. Адреса из .env не используются для подготовки БД.
const pg = createRequire(new URL("../packages/db/package.json", import.meta.url))("pg");
const bin = process.env.PG_BIN ?? (process.platform === "win32" ? "C:/Program Files/PostgreSQL/18/bin" : "");
const temp = mkdtempSync(join(tmpdir(), "seo-qa-"));
const data = join(temp, "postgres");
const secret = () => randomBytes(32).toString("hex");
const password = secret();
const services = [];

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

const dbPort = await freePort();
const webPort = await freePort();
const base = `http://127.0.0.1:${webPort}`;
const url = (role, db = "seo_test") => `postgres://${role}:${password}@127.0.0.1:${dbPort}/${db}`;
const admin = url("postgres");
const dbEnv = { TEST_DATABASE_URL: url("seo"), TEST_DATABASE_ADMIN_URL: admin, E2E_BASE_URL: base };
const appEnv = {
  DATABASE_URL: url("seo"), APP_URL: base, SETUP_CODE: secret(), BETTER_AUTH_SECRET: secret(),
  WORKER_LANE: "service", WORKER_HEARTBEAT_MS: "1000",
  EVIDENCE_DIR: join(temp, "evidence"), REPORTS_DIR: join(temp, "reports"),
  UPLOAD_DIR: join(temp, "uploads"), PROFILE_DIR: join(temp, "profiles"),
  BACKUP_DIR: join(temp, "backups"), MASTER_KEY_PATH: join(temp, "unused-master"),
};

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { env: { ...process.env, ...env }, encoding: "utf8", timeout: 120000 });
  if (result.status !== 0) {
    const message = `${result.stdout}\n${result.stderr}`.replaceAll(password, "***").replace(/postgres(?:ql)?:\/\/\S+/g, "[db]");
    throw new Error(`${command} ${args[0]} ${result.error?.code ?? ""}\n${message.slice(-900)}`);
  }
  return result.stdout;
}

async function prepare() {
  const pw = join(temp, "init");
  writeFileSync(pw, password, { mode: 0o600 });
  try {
    run(join(bin, "initdb"), ["-D", data, "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${pw}`, "--locale=C", "--encoding=UTF8", "--no-sync"]);
  } finally {
    writeFileSync(pw, "");
  }
  run(join(bin, "pg_ctl"), ["start", "-D", data, "-l", join(temp, "pg.log"), "-o", `-h 127.0.0.1 -p ${dbPort} -F`, "-w"]);
  const client = new pg.Client({ connectionString: url("postgres", "postgres") });
  await client.connect();
  try {
    for (const role of ["seo", "seo_migrator"]) await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    await client.query("CREATE DATABASE seo_test OWNER seo_migrator");
  } finally {
    await client.end();
  }
  const db = new pg.Client({ connectionString: admin });
  await db.connect();
  try {
    await db.query("CREATE EXTENSION vector");
  } finally {
    await db.end();
  }
  run(process.execPath, ["--import", "tsx", "packages/db/src/migrate.ts"], {
    MIGRATION_DATABASE_URL: url("seo_migrator"), DEPLOYMENT_ADMIN_DATABASE_URL: admin,
    PREFLIGHT_DATABASE_URL: admin, SKIP_DB_BACKUP: "1",
  });
  console.log("Миграции тестовой БД применены");
  console.log(run(process.execPath, ["scripts/integration.mjs"], dbEnv).trim());
}

function start(args, cwd) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...appEnv }, stdio: "ignore" });
  services.push(child);
  return child;
}

async function checkStack() {
  const web = start(["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(webPort)], "apps/web");
  const ready = async () => {
    if (web.exitCode !== null) throw new Error("Не удалось запустить web. Проверьте production-сборку");
    const response = await fetch(`${base}/api/readyz`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    return response && [response.status, (await response.json()).problems];
  };
  await expect.poll(ready, { timeout: 20000 }).toEqual([503, ["no_live_worker"]]);
  const worker = start(["--import", "tsx", "src/run.ts"], "apps/worker");
  await expect.poll(ready, { timeout: 30000 }).toEqual([200, []]);
  console.log("Readiness 503 → 200 после запуска worker");
  if (worker.exitCode !== null) throw new Error("Worker завершился до обработки задания");
  console.log(run(process.execPath, ["scripts/doctor.mjs"], dbEnv).trim());
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ baseURL: base });
    const api = page.request;
    const post = async (path, data, status = 201) => {
      const res = await api.post(path, { data, headers: { Origin: base } });
      expect(res.status(), path).toBe(status);
      return res.json();
    };
    const user = { email: "qa@example.test", password: secret() };
    await post("/api/setup", { ...user, setupCode: appEnv.SETUP_CODE });
    await post("/api/auth/sign-in/email", user, 200);
    const { project } = await post("/api/projects", { name: "QA", domain: "example.test" });
    const { runId, creditsReserved } = await post("/api/runs", {
      kind: "tool", id: "text_analyzer", projectId: project.id,
      input: { text: "Тестовый проект проверяет анализ текста без внешних запросов." },
    });
    expect(creditsReserved).toBe(0);
    await expect.poll(async () => {
      const { runs } = await (await api.get("/api/runs")).json();
      return runs.find(run => run.id === runId);
    }, { timeout: 30000 }).toMatchObject({ status: "done", creditsUsed: 0, creditsReserved: 0 });
    await page.goto(`/runs/${runId}`);
    await expect(page.getByRole("heading", { name: "Анализ текста", exact: true })).toBeVisible();
    await expect(page.locator("dt", { hasText: "Потрачено кредитов" }).locator("+ dd")).toHaveText("0");
    console.log("Проект → очередь → анализ текста → отчёт в Chrome, списано 0 кредитов");
  } finally {
    await browser.close();
  }
}

try {
  await prepare();
  await checkStack();
} finally {
  for (const child of services) child.kill();
  const status = spawnSync(join(bin, "pg_ctl"), ["status", "-D", data]).status;
  if (status === 0) {
    run(join(bin, "pg_ctl"), ["stop", "-D", data, "-m", "fast", "-w"]);
  }
  // Только созданный этим запуском каталог, после остановки Postgres.
  if ([0, 3, 4].includes(status)) rmSync(temp, { recursive: true, maxRetries: 5, retryDelay: 200 });
}
