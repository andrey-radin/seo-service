import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const PROFILE = "C:/Temp/opencode/profiles/wordstat";
const COOKIES = "C:/Temp/opencode/wordstat-session-cookies.json";
const STATE = "C:/Temp/opencode/wordstat-session-state.json";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";

mkdirSync(PROFILE, { recursive: true });
const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 900 },
});
try {
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto("https://wordstat.yandex.ru/", { waitUntil: "domcontentloaded" });
  const input = page.locator("input:visible:not([type=checkbox])").first();
  await input.waitFor({ state: "visible", timeout: 30_000 });
  await input.fill("wolf");
  await input.press("Enter");
  await page.waitForFunction(() =>
    location.hostname === "wordstat.yandex.ru" && document.querySelectorAll("table tbody tr").length > 0,
  null, { timeout: 300_000 });
  await page.waitForTimeout(2_000);
  const cookies = await context.cookies();
  writeFileSync(COOKIES, JSON.stringify({ cookies }, null, 2));
  await context.storageState({ path: STATE });
  console.log(JSON.stringify({ ok: true, url: page.url(), cookieCount: cookies.length, path: STATE }));
} finally {
  await context.close();
}
