import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = "http://localhost:3000";
const PROJECT_ID = "cd41bb98-836d-4389-8d37-a582c40295ec";
const OUT = "D:/template/data/reports/wolf/ui-smoke.json";
const EMAIL = process.env.UI_TEST_EMAIL;
const PASSWORD = process.env.UI_TEST_PASSWORD;
if (!EMAIL || !PASSWORD) throw new Error("UI_TEST_EMAIL and UI_TEST_PASSWORD are required");

type Entry = {
  href: string;
  kind: "tool" | "scenario";
  status: number;
  h1: string;
  form: boolean;
  labels: string[];
  request: Record<string, unknown> | null;
  issues: string[];
  error: string | null;
  consoleErrors: string[];
};

type KeyPage = {
  href: string;
  status: number;
  h1: string;
  expectedText: string | null;
  foundText: boolean;
  consoleErrors: string[];
};

async function main(): Promise<void> {
  mkdirSync("D:/template/data/reports/wolf", { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage();
  const entries: Entry[] = [];
  try {
    await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.getByRole("button", { name: "Войти" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), null, { timeout: 15_000 });

    await page.goto(`${BASE}/tools`, { waitUntil: "domcontentloaded" });
    const toolLinks = await page.locator('a[href^="/tools/"]').evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")!).filter((href, index, all) => all.indexOf(href) === index),
    );
    const primaryToolCount = await page.locator('main section a[href^="/tools/"]').count();
    const secondaryToolCount = await page.locator('main details a[href^="/tools/"]').count();
    const secondaryCollapsed = await page.locator("main details").getAttribute("open") === null;
    const scenarioCardsOnTools = await page.locator('main a[href^="/scenarios/"]').count();
    await page.goto(`${BASE}/scenarios`, { waitUntil: "domcontentloaded" });
    const scenarioLinks = await page.locator('a[href^="/scenarios/"]').evaluateAll((links) =>
      links.map((link) => link.getAttribute("href")!).filter((href, index, all) => all.indexOf(href) === index),
    );

    for (const [kind, links] of [["tool", toolLinks], ["scenario", scenarioLinks]] as const) {
      for (const href of links) {
        const consoleErrors: string[] = [];
        const onConsole = (message: { type(): string; text(): string }): void => {
          if (message.type() === "error") consoleErrors.push(message.text());
        };
        const onPageError = (error: Error): void => { consoleErrors.push(error.message); };
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        let request: Record<string, unknown> | null = null;
        const route = async (route: { request(): { method(): string; url(): string; postData(): string | null }; fulfill(options: { status?: number; contentType?: string; body?: string }): Promise<void> }): Promise<void> => {
          if (route.request().method() !== "POST") { await route.fulfill({ status: 200, body: "" }); return; }
          try { request = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>; } catch { request = { raw: route.request().postData() }; }
          await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "UI smoke intercepted", issues: [] }) });
        };
        await page.route("**/api/runs", route);
        const response = await page.goto(`${BASE}${href}`, { waitUntil: "domcontentloaded" });
        const form = page.locator("main form");
        const labels = await form.locator("label").allTextContents();
        if (await form.count() > 0) {
          const projectSelect = form.locator("select").first();
          const hasProject = await projectSelect.locator(`option[value="${PROJECT_ID}"]`).count();
          if (hasProject > 0) await projectSelect.selectOption(PROJECT_ID);
          const submit = form.getByRole("button", { name: /^Запустить/ });
          if (await submit.count() > 0) await submit.click();
          await page.waitForTimeout(350);
        }
        const issues = await form.locator("ul.text-red-600 li").allTextContents();
        const errorNode = form.locator("p.text-red-600").first();
        const error = await errorNode.count() > 0 ? (await errorNode.textContent())?.trim() ?? null : null;
        const unexpectedConsoleErrors = request === null
          ? consoleErrors
          : consoleErrors.filter((message) => !message.includes("400 (Bad Request)"));
        entries.push({
          href,
          kind,
          status: response?.status() ?? 0,
          h1: (await page.locator("main h1").first().textContent())?.trim() ?? "",
          form: await form.count() > 0,
          labels: labels.map((label) => label.replace(/\s+/gu, " ").trim()).filter(Boolean),
          request,
          issues,
          error,
          consoleErrors: unexpectedConsoleErrors,
        });
        await page.unroute("**/api/runs", route);
        page.off("console", onConsole);
        page.off("pageerror", onPageError);
      }
    }
    const projectPages: Array<{ href: string; status: number; h1: string; bodyText: string; consoleErrors: string[] }> = [];
    for (const href of [
      `/projects/${PROJECT_ID}`,
      `/projects/${PROJECT_ID}/content`,
      `/projects/${PROJECT_ID}/content/calendar`,
      `/projects/${PROJECT_ID}/recommendations`,
      `/projects/${PROJECT_ID}/actions`,
      `/projects/${PROJECT_ID}/monitoring`,
      `/projects/${PROJECT_ID}/forecast`,
      `/projects/${PROJECT_ID}/results`,
      `/projects/${PROJECT_ID}/settings`,
    ]) {
      const consoleErrors: string[] = [];
      const onConsole = (message: { type(): string; text(): string }): void => {
        if (message.type() === "error") consoleErrors.push(message.text());
      };
      const onPageError = (error: Error): void => { consoleErrors.push(error.message); };
      page.on("console", onConsole);
      page.on("pageerror", onPageError);
      const response = await page.goto(`${BASE}${href}`, { waitUntil: "domcontentloaded" });
      const h1 = await page.locator("main h1").first().textContent({ timeout: 5_000 }).catch(() => null);
      const bodyText = await page.locator("body").textContent({ timeout: 5_000 }).catch(() => "");
      projectPages.push({
        href,
        status: response?.status() ?? 0,
        h1: h1?.trim() ?? "",
        bodyText: bodyText?.replace(/\s+/gu, " ").trim().slice(0, 500) ?? "",
        consoleErrors,
      });
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
    }

    const keyPages: KeyPage[] = [];
    for (const check of [
      { href: "/", expectedText: "Что требует внимания" },
      { href: "/projects", expectedText: "Проекты" },
      { href: "/settings", expectedText: "Текущие параметры системы" },
      { href: "/admin/llm", expectedText: "Быстрый пресет" },
      { href: "/tools", expectedText: "Дополнительные и служебные инструменты" },
      { href: "/scenarios", expectedText: "SEO-работы" },
    ]) {
      const consoleErrors: string[] = [];
      const onConsole = (message: { type(): string; text(): string }): void => {
        if (message.type() === "error") consoleErrors.push(message.text());
      };
      const onPageError = (error: Error): void => { consoleErrors.push(error.message); };
      page.on("console", onConsole);
      page.on("pageerror", onPageError);
      const response = await page.goto(`${BASE}${check.href}`, { waitUntil: "domcontentloaded" });
      const h1 = (await page.locator("main h1").first().textContent({ timeout: 5_000 }).catch(() => ""))?.trim() ?? "";
      const bodyText = (await page.locator("body").textContent({ timeout: 5_000 }).catch(() => "")) ?? "";
      keyPages.push({
        href: check.href,
        status: response?.status() ?? 0,
        h1,
        expectedText: check.expectedText,
        foundText: bodyText.includes(check.expectedText),
        consoleErrors,
      });
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
    }

    await page.goto(`${BASE}/scenarios/quick_audit?from=tools`, { waitUntil: "domcontentloaded" });
    await page.getByRole("link", { name: "← Инструменты" }).click();
    await page.waitForURL((url) => url.pathname === "/tools", null, { timeout: 5_000 });
    const scenarioBackNavigation = page.url().endsWith("/tools");

    await page.goto(`${BASE}/scenarios/quick_audit?project=${PROJECT_ID}`, { waitUntil: "domcontentloaded" });
    const contextSelect = page.locator("main form select").first();
    const projectContextForm = await contextSelect.inputValue() === PROJECT_ID;
    await page.getByRole("link", { name: "← Проект" }).click();
    await page.waitForURL((url) => url.pathname === `/projects/${PROJECT_ID}`, null, { timeout: 5_000 });

    await page.goto(`${BASE}/projects/${PROJECT_ID}/results`, { waitUntil: "domcontentloaded" });
    const reportHref = await page.locator('a[href^="/api/reports/"]').first().getAttribute("href").catch(() => null);
    const reportDownload = reportHref
      ? { href: reportHref, status: (await page.request.get(`${BASE}${reportHref}`)).status() }
      : null;

    await page.goto(`${BASE}/projects/${PROJECT_ID}/monitoring`, { waitUntil: "domcontentloaded" });
    const monitoringScheduleUi = (await page.locator("body").textContent())?.includes("Регулярные проверки") ?? false;
    const scheduleResponse = await page.request.get(`${BASE}/api/projects/${PROJECT_ID}/schedules`);
    const scheduleBody = await scheduleResponse.json() as { schedules?: Array<{ kind?: string }> };
    const operationalScheduleApi = {
      status: scheduleResponse.status(),
      onlyOperational: (scheduleBody.schedules ?? []).every((schedule) =>
        schedule.kind === "monitoring" || schedule.kind === "neuro_monitoring"),
    };

    const removedRoutes: Array<{ href: string; status: number }> = [];
    for (const href of ["/share/ui-smoke-removed", "/api/shares", "/api/shares/token/ui-smoke-removed", "/api/acceptances"]) {
      const response = await page.request.get(`${BASE}${href}`);
      removedRoutes.push({ href, status: response.status() });
    }
    const settingsText = (await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" }).then(() => page.locator("body").textContent())) ?? "";
    const removedSettingsBlocksAbsent = !settingsText.includes("Согласия и риски") && !settingsText.includes("Гостевой доступ по ссылкам");
    const adminApiKeysVisible = settingsText.includes("API-ключи (REST v1)");

    const summary = {
      total: entries.length,
      tools: entries.filter((entry) => entry.kind === "tool").length,
      scenarios: entries.filter((entry) => entry.kind === "scenario").length,
      primaryToolCount,
      secondaryToolCount,
      secondaryCollapsed,
      scenarioCardsOnTools,
      scenarioBackNavigation,
      projectContextForm,
      reportDownload,
      monitoringScheduleUi,
      operationalScheduleApi,
      removedRoutes,
      removedSettingsBlocksAbsent,
      adminApiKeysVisible,
      pageErrors: entries.filter((entry) => entry.status !== 200 || entry.consoleErrors.length > 0).length,
      projectPages,
      projectPageErrors: projectPages.filter((entry) => entry.status !== 200 || entry.consoleErrors.length > 0).length,
      keyPages,
      keyPageErrors: keyPages.filter((entry) => entry.status !== 200 || !entry.foundText || entry.consoleErrors.length > 0).length,
      removedRouteErrors: removedRoutes.filter((entry) => entry.status !== 404).length,
      requests: entries.filter((entry) => entry.request !== null).length,
      validationOnly: entries.filter((entry) => entry.request === null && (entry.issues.length > 0 || entry.error !== null)).length,
      entries,
    };
    writeFileSync(OUT, JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ...summary, entries: undefined }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
