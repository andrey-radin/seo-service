/**
 * Smoke-проверка LLM-провайдера (адаптер A, §9.5) на живом [OI]-совместимом API.
 * Запуск: pnpm --filter @seo/llm smoke
 * Секреты не печатаются: только модель, латентность и usage.
 */
import { defaultDotEnvPaths, loadRuntimeDotEnv, parseEnv } from "@seo/shared";
import { z } from "zod";
import { createLlmProvider } from "../src/config";

async function main(): Promise<void> {
  loadRuntimeDotEnv(defaultDotEnvPaths());
  const env = parseEnv();
  if (!env.LLM_BASE_URL) {
    throw new Error("LLM_BASE_URL не задан в окружении/.env");
  }
  const provider = createLlmProvider(env);
  process.stdout.write(`base: ${env.LLM_BASE_URL}\nmodel: ${env.LLM_MODEL ?? "(default)"}\n`);

  const startedModels = Date.now();
  const models = await provider.listModels();
  process.stdout.write(
    `models: ${models.length} (${Date.now() - startedModels}ms) -> ${models
      .slice(0, 8)
      .map((model) => model.id)
      .join(", ")}\n`,
  );

  const started = Date.now();
  const result = await provider.complete(
    [{ role: "user", content: "Ответь одним словом: ping" }],
    // reasoning-модели тратят токены на размышление до content
    { maxTokens: 1024, temperature: 0 },
  );
  process.stdout.write(
    `complete: ${Date.now() - started}ms | model=${result.model} | tokens=${result.usage.totalTokens} | cost=$${result.costUsd}\n`,
  );
  process.stdout.write(`text: ${result.text.trim().slice(0, 80)}\n`);

  const structured = await provider.completeStructured({
    taskKind: "client.smoke_check",
    messages: [
      { role: "user", content: 'Верни JSON: {"status":"ok","latency_ok":true}' },
    ],
    schema: z.object({ status: z.string(), latency_ok: z.boolean() }),
    schemaName: "smoke_check",
    options: { maxTokens: 1024, temperature: 0 },
  });
  process.stdout.write(
    `structured: retries=${structured.retries} | tokens=${structured.completion.usage.totalTokens} | value=${JSON.stringify(structured.value)}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`smoke failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
