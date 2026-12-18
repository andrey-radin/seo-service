#!/usr/bin/env node
/**
 * Gate: §17.22 CI-gates правил.
 *  (1) source_hash изменился без bump impl_version → fail (сверка с коммиченным манифестом);
 *  (2) файл в helpers изменился без bump core_helpers_version → fail;
 *  (3) shared_reachable_hash изменился без bump core_helpers_version → fail;
 *  (4) rules-manifest.json не соответствует исходникам → fail;
 *  (5) rules импортируют ТОЛЬКО helpers (import-graph rules → shared запрещён).
 *
 * Логика: регенерируем манифест (build:manifest) и сверяем с git INDEX. Для gates (1)-(3)
 * сравниваем коммиченный/проиндексированный манифест с регенерированным: правки в правилах/
 * helpers/shared должны сопровождаться bump core_helpers_version или impl_version.
 */
import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = resolve(ROOT, "packages/core/rules-manifest.json");
const problems = [];

function run(command, args) {
  // pnpm — pnpm.cmd на Windows; выполняем через shell (нужен для .cmd shim).
  const cmd = process.platform === "win32" && command === "pnpm" ? "pnpm.cmd" : command;
  return execSync(`"${cmd}" ${args.map((a) => `"${a}"`).join(" ")}`, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
}

// 0) Регенерация точного манифеста из текущих исходников.
try {
  run("pnpm", ["--filter", "@seo/core", "build:manifest"]);
} catch (e) {
  problems.push(`build:manifest не удался: ${e.message}`);
}

const fresh = JSON.parse(readFileSync(MANIFEST, "utf8"));

// 4) Файл манифеста должен быть проиндексирован и соответствовать исходникам.
let committed = null;
try {
  committed = JSON.parse(run("git", ["show", ":packages/core/rules-manifest.json"]));
} catch {
  problems.push("rules-manifest.json не добавлен в индекс (не забыли git add?).");
}

if (committed) {
  const strip = ({ ruleset_version: _ruleset_version, ...rest }) => rest;
  const freshCore = strip(fresh);
  const committedCore = strip(committed);
  const freshCoreS = JSON.stringify(freshCore);
  const committedCoreS = JSON.stringify(committedCore);

  if (freshCoreS !== committedCoreS) {
    problems.push("rules-manifest.json не соответствует исходникам (нужен git add).");
  }

  // 1) Правила изменились без bump impl_version (helpers/version не тронуты) → fail.
  const freshById = new Map(fresh.rules.map((r) => [r.id, r]));
  const committedById = new Map(committed.rules.map((r) => [r.id, r]));
  if (freshCoreS !== committedCoreS) {
    const changedRules = [];
    for (const [id, fr] of freshById) {
      const cr = committedById.get(id);
      if (!cr) continue;
      if (fr.source_hash !== cr.source_hash && fr.impl_version === cr.impl_version) {
        changedRules.push(id);
      }
    }
    for (const id of changedRules) {
      problems.push(`правило ${id}: source_hash изменился без bump impl_version`);
    }
    if (changedRules.length === 0) {
      // Манифест отличается, но ни одно правило не изменено по hash — правки правил/helpers.
      problems.push("исходники core/rules или helpers изменились без bump версии");
    }
  }

  // 2) helpers_hash изменился без bump core_helpers_version.
  if (
    committed.helpers_hash !== undefined &&
    fresh.helpers_hash !== committed.helpers_hash &&
    fresh.core_helpers_version === committed.core_helpers_version
  ) {
    problems.push("файлы helpers изменились без bump core_helpers_version");
  }

  // 3) shared_reachable_hash изменился без bump core_helpers_version.
  if (
    fresh.shared_reachable_hash !== committed.shared_reachable_hash &&
    fresh.core_helpers_version === committed.core_helpers_version
  ) {
    problems.push("shared_reachable_hash изменился без bump core_helpers_version");
  }
}

// 5) Rules импортируют ТОЛЬКО helpers (не @seo/shared напрямую).
const rulesDir = resolve(ROOT, "packages/core/src/rules");
const walk = (d) => {
  const out = [];
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.ts$/.test(e) && !e.endsWith(".test.ts") && e !== "index.ts" && e !== "types.ts") out.push(p);
  }
  return out;
};
for (const file of walk(rulesDir)) {
  const src = readFileSync(file, "utf8");
  const bareShared = /(?:from\s+["']|import\(["'])(@seo\/shared)["']/.exec(src);
  if (bareShared) {
    problems.push(`правило импортирует @seo/shared напрямую: ${file} (gate 5, только helpers)`);
  }
}

if (problems.length > 0) {
  process.stderr.write("rules-gate: найдены нарушения:\n");
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  process.exit(1);
}
process.stdout.write("rules-gate: манифест в порядке, версии согласованы ✓\n");
process.exit(0);
