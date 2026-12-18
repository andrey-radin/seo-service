import { chromium } from "playwright-core";

/**
 * Вход в Qwen через headed Chrome + проверка ответа (§13.2). Пароль не используем.
 * Playwright launchPersistentContext: сессия сохраняется в userDataDir; close()
 * закрывает профиль. Проверка: entry point chat.qwen.ai + ответ .markdown-content.
 */

const userDataDir = "C:\\Temp\\opencode\\profiles\\qwen";
const entryUrl = "https://chat.qwen.ai/";

export async function runQwenSmoke() {
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    headless: false,
    args: ["--disable-infobars", "--start-maximized"],
  });
  const pages = context.pages();
  const page = pages[0] ?? (await context.newPage());
  await page.goto(entryUrl, { waitUntil: "networkidle" });
  console.log(`qwen-open url=${await page.url()} title=${JSON.stringify(await page.title())}`);

  try {
    await page.waitForTimeout(180000);
    const bodyText = await page.locator("body").textContent().catch(() => "");
    const body = bodyText ?? "";
    const loginMarkers = ["войти", "вход", "sign in", "log in", "login", "continue with google", "войдите в аккаунт"].filter((marker) => body.toLowerCase().includes(marker));
    await page.screenshot({ path: "C:\\Temp\\opencode\\qwen-auth.png" });
    console.log(`qwen-auth url=${await page.url()} title=${JSON.stringify(await page.title())} login_markers=${loginMarkers.length}`);
    if (loginMarkers.length > 0) throw new Error("login_required");
    const prompt = "Проверка Qwen: ответь одним словом SEO.";
    await page.fill("textarea", prompt);
    await page.click('button[type="submit"], button[aria-label="Send"]');
    await page.waitForSelector(".markdown-content, [class*='markdown']", { timeout: 30000 });
    const text = await page.locator(".markdown-content, [class*='markdown']").first().textContent();
    console.log(`qwen-answer ok=true len=${text?.length ?? 0} url=${await page.url()}`);
  } catch (error) {
    console.log(`qwen-answer ok=false url=${await page.url()} error=${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
  } finally {
    await context.close();
  }
}

runQwenSmoke().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
