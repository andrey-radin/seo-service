/**
 * §27: живой прогон eval-harness для чата по проекту.
 *
 * Запуск (нужны LLM_BASE_URL / LLM_MODEL / LLM_API_KEY):
 *   pnpm --filter @seo/retrieval exec tsx scripts/chat-eval.ts
 *   pnpm --filter @seo/retrieval exec tsx scripts/chat-eval.ts --baseline data/eval/project_chat-<ts>.json
 *
 * Прогон ничего не пишет в БД и не тратит кредиты пользователей: это отдельный
 * вызов провайдера с фикстурой проекта. Отчёт сохраняется в `data/eval/`
 * (каталог в .gitignore — это runtime-данные), а с `--baseline` печатается
 * дифф: регрессии (было верно — стало неверно) отдельно от улучшений.
 *
 * Без ключа скрипт честно падает с объяснением, а не «проходит на пустоте».
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createLlmProvider, diffEval, runEval, type EvalReport } from "@seo/llm";
import { defaultDotEnvPaths, loadRuntimeDotEnv, parseEnv } from "@seo/shared";
import {
  CHAT_EVAL_CASES,
  CHAT_EVAL_DATASET,
  CHAT_EVAL_PROMPT_VERSION,
  buildChatEvalRequest,
} from "../src/eval";

loadRuntimeDotEnv(defaultDotEnvPaths());

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function printReport(report: EvalReport): void {
  process.stdout.write(
    `dataset=${report.dataset} prompt=${report.promptVersion} model=${report.model ?? "—"}\n`,
  );
  for (const testCase of report.cases) {
    const mark = testCase.passed ? "ok  " : "FAIL";
    process.stdout.write(`  ${mark} ${testCase.id}\n`);
    for (const failure of testCase.failures) process.stdout.write(`       ${failure}\n`);
  }
  process.stdout.write(`passed ${report.passed}/${report.cases.length} (${report.passRate})\n`);
}

async function main(): Promise<void> {
  // parseEnv валидирует обязательные переменные целиком (включая DATABASE_URL):
  // для eval это лишнее, поэтому берём только LLM-часть и падаем честно.
  const env = parseEnv();
  if (!env.LLM_API_KEY && !env.LLM_BASE_URL) {
    throw new Error("нет LLM_API_KEY/LLM_BASE_URL: живой eval не может быть выполнен");
  }
  const provider = createLlmProvider(env);

  const report = await runEval({
    dataset: CHAT_EVAL_DATASET,
    promptVersion: CHAT_EVAL_PROMPT_VERSION,
    cases: CHAT_EVAL_CASES,
    provider,
    build: (testCase) => buildChatEvalRequest(testCase),
  });

  printReport(report);

  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const outPath = resolve(`data/eval/${report.dataset}-${stamp}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`report: ${outPath}\n`);

  const baselinePath = arg("baseline");
  if (baselinePath) {
    const baseline = JSON.parse(readFileSync(resolve(baselinePath), "utf8")) as EvalReport;
    const diff = diffEval(baseline, report);
    process.stdout.write(
      `diff: comparable=${diff.comparable} regressions=${diff.regressions.length} ` +
        `improvements=${diff.improvements.length} added=${diff.added.length} removed=${diff.removed.length}\n`,
    );
    for (const id of diff.regressions) process.stdout.write(`  regression: ${id}\n`);
    for (const id of diff.improvements) process.stdout.write(`  improvement: ${id}\n`);
    if (!diff.comparable) {
      process.stdout.write("  сравнение некорректно: другой набор или версия промпта\n");
    }
    if (diff.regressions.length > 0) process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`chat-eval failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
