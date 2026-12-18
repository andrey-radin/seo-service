import { defineConfig } from "@playwright/test";

const STORAGE_STATE = "e2e/.auth/user.json";

/**
 * E2E-смоук против запущенного dev-сервера (`pnpm web:dev`, :3000).
 * Требует QA-пользователя qa-audit@test.local (см. packages/db/tmp-qa-user.mts).
 * Сессия создаётся один раз в auth.setup.ts и раздаётся через storageState.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    // Системный Chrome вместо скачиваемого Chromium (playwright install
    // на этой машине идёт очень медленно). Для чистого CI — channel убрать
    // и поставить `playwright install chromium`.
    {
      name: "desktop",
      use: { channel: "chrome", viewport: { width: 1440, height: 900 }, storageState: STORAGE_STATE },
      dependencies: ["setup"],
    },
    {
      name: "mobile",
      use: { channel: "chrome", viewport: { width: 390, height: 844 }, storageState: STORAGE_STATE },
      dependencies: ["setup"],
    },
  ],
});
