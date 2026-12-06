// Временный скрипт: скриншоты ключевых страниц для README (docs/screenshots/).
// Запуск: pnpm exec tsx scripts/ux-screenshots.mts (dev-сервер на :3000).
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OUT = "docs/screenshots";

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  storageState: "e2e/.auth/user.json",
  viewport: { width: 1440, height: 900 },
  colorScheme: "dark",
  deviceScaleFactor: 1,
});
const page = await context.newPage();

async function shot(path: string, name: string) {
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  console.log("saved", name);
}

// Проект для детальных страниц — первый из списка.
await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
const projectHref = await page
  .locator('a[href^="/projects/"]:not([href="/projects/new"])')
  .first()
  .getAttribute("href");
const projectId = projectHref?.split("/").filter(Boolean).pop() ?? "";

await shot("/projects", "projects");
if (projectId) {
  await shot(`/projects/${projectId}`, "project-overview");
  await shot(`/projects/${projectId}/monitoring`, "monitoring");
  await shot(`/projects/${projectId}/results`, "results");
  await shot(`/projects/${projectId}/chat`, "chat");
}
await shot("/runs", "runs");
await shot("/tools", "tools");
await shot("/scenarios", "scenarios");

await browser.close();
