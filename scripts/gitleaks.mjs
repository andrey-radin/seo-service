#!/usr/bin/env node
/**
 * Gate: gitleaks на весь репозиторий (§8, §28.16).
 * В CI запускается штатный gitleaks action; локально — этот скрипт.
 * Fail-fast при любых секретах в tracked-файлах.
 */
import { spawnSync } from "node:child_process";

const result = spawnSync("gitleaks", ["detect", "--source", ".", "--verbose", "--no-banner"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (result.status !== 0) {
  process.stderr.write(
    "\ngitleaks: обнаружены потенциальные секреты. Удалите их из tracked-файлов или 'git add' новую ротацию через safe path.\n",
  );
  process.exit(result.status ?? 1);
}

process.stdout.write("gitleaks: чисто ✓\n");
process.exit(0);
