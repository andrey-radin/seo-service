import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { integrationComplete, testDatabasePair } from "./quality.mjs";

if (!testDatabasePair(process.env)) {
  console.error("Задайте TEST_DATABASE_URL и TEST_DATABASE_ADMIN_URL для разных ролей одной отдельной тестовой БД.");
  process.exit(1);
}

const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));
const run = spawnSync(process.execPath, [vitest, "run", ".integration.test.", "--no-file-parallelism"], {
  env: { ...process.env, SEO_INTEGRATION_REPORT: "1" },
  encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
});
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error("Нет отчёта Vitest по PostgreSQL. Проверьте установку зависимостей.");
  process.exit(1);
}
console.log(`PostgreSQL — пройдено ${report.numPassedTests} из ${report.numTotalTests}`);
for (const suite of report.testResults) {
  for (const test of suite.assertionResults) {
    if (test.status !== "passed") console.error(test.status, test.fullName);
  }
  if (suite.status === "failed") console.error(suite.name);
}
if (run.status !== 0 || !integrationComplete(report)) process.exitCode = 1;
