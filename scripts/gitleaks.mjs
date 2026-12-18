#!/usr/bin/env node
/**
 * История Git без внешних textconv-фильтров. В CI используется gitleaks action.
 */
import { spawnSync } from "node:child_process";

import { scanComplete } from "./quality.mjs";

const result = spawnSync("gitleaks", ["git", "--log-opts=--all --no-textconv", "--redact", "--no-banner", "--no-color", "."], { encoding: "utf8" });
const log = `${result.stdout}\n${result.stderr}`;

if (!scanComplete(result.status, log)) {
  console.error(result.error?.code === "ENOENT" ? "gitleaks не установлен" :
    /leaks found:\s*[1-9]/i.test(log) ? "gitleaks: есть находки" : "gitleaks: нет подтверждения полного сканирования истории Git");
  process.exit(1);
}

console.log(`gitleaks: ${log.match(/\d+ commits? scanned/)[0]}, чисто ✓`);
