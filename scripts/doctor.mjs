import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { readiness, testDatabasePair } from "./quality.mjs";

function check(name, ok, detail = "") {
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name} ${detail}`.trim());
  if (!ok) process.exitCode = 1;
}

const [major, minor] = process.versions.node.split(".").map(Number);
check("Node.js", major > 22 || major === 22 && minor >= 12, process.version);
const { packageManager } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
check(packageManager, process.env.npm_config_user_agent?.split(" ")[0] === packageManager.replace("@", "/"));
for (const bin of ["git", "gitleaks"]) {
  check(bin, spawnSync(bin, [bin === "git" ? "--version" : "version"], { timeout: 5000 }).status === 0);
}
try {
  const browser = await chromium.launch({ channel: "chrome", timeout: 10000 });
  await browser.close();
  check("Playwright + Chrome", true);
} catch {
  check("Playwright + Chrome", false);
}

const pg = createRequire(new URL("../packages/db/package.json", import.meta.url))("pg");
if (!testDatabasePair(process.env)) {
  check("TEST_DATABASE_URL / TEST_DATABASE_ADMIN_URL", false);
} else {
  for (const name of ["TEST_DATABASE_URL", "TEST_DATABASE_ADMIN_URL"]) {
    const client = new pg.Client({ connectionString: process.env[name], connectionTimeoutMillis: 3000, query_timeout: 3000 });
    try {
      await client.connect();
      const result = await client.query("SELECT to_regclass('public.runs') IS NOT NULL AS migrated");
      check(name, result.rows[0].migrated);
    } catch {
      check(name, false);
    } finally {
      await client.end();
    }
  }
}
for (const path of ["/api/healthz", "/api/readyz"]) {
  try {
    const url = new URL(path, process.env.E2E_BASE_URL ?? "http://localhost:3000");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error();
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
    const body = await res.json();
    const state = path === "/api/readyz" ? readiness(res.status, body) : res.ok && body.status === "ok" ? "ok" : "invalid_response";
    check(path, state === "ok", state);
  } catch {
    check(path, false, "нет ответа локального приложения");
  }
}
