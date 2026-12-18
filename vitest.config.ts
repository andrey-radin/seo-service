import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: {
    jsx: { runtime: "automatic" },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./apps/web/src", import.meta.url)) },
  },
  test: {
    include: ["packages/**/*.test.ts", "apps/**/*.test.{ts,tsx}", "scripts/*.test.mjs"],
    exclude: ["**/node_modules/**", "**/.next/**", "**/dist/**"],
    environment: "node",
    reporters: process.env.SEO_INTEGRATION_REPORT === "1" ? [["json", { stdout: true }]] : ["default"],
    // Юнит-тесты укладываются в миллисекунды, но на Windows создание и удаление
    // временных каталогов (mkdtemp/rmSync) под антивирусом и параллельной
    // нагрузкой легко выходит за 5 с. Таймаут поднят, чтобы такие тесты не
    // считались упавшими; зависание логики всё равно поймается.
    testTimeout: 15_000,
    hookTimeout: 15_000,
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/index.ts", "**/schema/**"],
    },
  },
});
