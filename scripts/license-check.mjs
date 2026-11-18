#!/usr/bin/env node
/**
 * Gate: лицензии всего dependency-графа (§22/§28).
 * Allowlist — только permissive-лицензии; GPL/AGPL/SSPL/LGPL и unknown запрещены.
 * Источник данных: `pnpm licenses list --json` (ключи — названия лицензий).
 */
import { execSync } from "node:child_process";

const ALLOWLIST = new Set([
  "MIT",
  "MIT-0",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "MPL-2.0",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "CC-BY-4.0",
  "Zlib",
  "Python-2.0",
]);

const BLOCKED_PREFIXES = ["GPL", "AGPL", "SSPL", "LGPL"];
const SKIP = new Set(["UNLICENSED", "SEE LICENSE IN"]);

let out;
try {
  out = execSync("pnpm licenses list --json", {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (error) {
  process.stderr.write(`license-check: pnpm licenses list недоступен: ${error.message}\n`);
  process.exit(2);
}

let parsed;
try {
  parsed = JSON.parse(out);
} catch {
  process.stderr.write("license-check: не удалось разобрать JSON из pnpm licenses list\n");
  process.exit(2);
}

const problems = [];
/** license → package (для сообщений). Скоупы (blueoak/minimatch) учтены по имени. */
for (const [licenseRaw, packages] of Object.entries(parsed)) {
  const license = licenseRaw.trim();

  if (BLOCKED_PREFIXES.some((prefix) => license.toUpperCase().startsWith(prefix))) {
    for (const pkg of packages) {
      problems.push(`${pkg.name}: запрещённая лицензия ${license}`);
    }
    continue;
  }

  if (!ALLOWLIST.has(license)) {
    const isMissing = SKIP.has(license) || !license;
    for (const pkg of packages) {
      problems.push(
        isMissing
          ? `${pkg.name}: лицензия не определена (${license || "UNKNOWN"})`
          : `${pkg.name}: лицензия вне allowlist (${license})`,
      );
    }
  }
}

if (problems.length > 0) {
  process.stderr.write("license-check: проблемы с лицензиями:\n");
  for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
  process.exit(1);
}

process.stdout.write("license-check: все лицензии в allowlist ✓\n");
process.exit(0);
