import { expect, test, type Page } from "@playwright/test";

// Учётка создаётся `pnpm qa:user`; email/пароль — env E2E_QA_EMAIL / E2E_QA_PASSWORD.
const EMAIL = process.env.E2E_QA_EMAIL ?? "qa-audit@test.local";
const PASSWORD = process.env.E2E_QA_PASSWORD ?? "Qa-Audit-2026!";

/** Публичные страницы без авторизации. */
const PUBLIC_PAGES = ["/login"];

/** Страницы внутри приложения (сессия из storageState, см. auth.setup.ts). */
const APP_PAGES = [
  "/",
  "/inbox",
  "/tools",
  "/projects",
  "/system",
  "/runs",
  "/integrations",
  "/notifications",
  "/settings",
  "/admin",
];

/** Форма логина — для теста самого флоу (без storageState-сессии). */
async function uiLogin(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  const login = page.waitForResponse(response => response.url().endsWith("/api/auth/sign-in/email") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Войти" }).click();
  expect((await login).status(), "Ответ формы входа").toBe(200);
  await page.waitForURL((url) => url.pathname === "/");
}

async function openFirstProject(page: Page): Promise<string> {
  await page.goto("/projects");
  const card = page.locator('main a[href^="/projects/"]:not([href="/projects/new"])').first();
  await expect(card, "Для проверки нужен хотя бы один доступный проект").toBeVisible();
  const href = await card.getAttribute("href");
  await card.click();
  await expect(page).toHaveURL((url) => url.pathname === href);
  await expect(page.getByRole("navigation", { name: "Разделы обзора" })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function visitProjectSection(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), `${path} должен отдавать 200`).toBe(200);
  if (path.endsWith("/content")) {
    await expect(page.getByRole("link", { name: "Редакционный календарь" })).toBeVisible();
  } else {
    await expect(page.locator("main h2").first()).toBeVisible();
  }
}

function collectPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (msg) => {
    // "Failed to load resource" дублирует response/requestfailed ниже.
    if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource")) {
      errors.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("response", (res) => {
    const status = res.status();
    if (status >= 400 && !res.url().includes("favicon")) {
      errors.push(`http ${status}: ${res.url()}`);
    }
  });
  page.on("requestfailed", (req) => {
    errors.push(`requestfailed: ${req.url()} (${req.failure()?.errorText ?? "?"})`);
  });
  return errors;
}

test.describe("smoke: авторизация и публичные страницы", () => {
  test("тема сохраняется при гидратации страницы входа", async ({ page }) => {
    await page.context().clearCookies();
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("seo-theme", "dark"));
    const errors = collectPageErrors(page);
    await page.goto("/login");
    await page.locator('input[type="email"]').fill("theme@example.test");
    await page.locator('input[type="password"]').fill("test");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(errors).toEqual([]);
  });

  test("неверный пароль показывает русскую ошибку", async ({ page }) => {
    await page.context().clearCookies();
    await page.goto("/login");
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill("wrong-password");
    await page.getByRole("button", { name: "Войти" }).click();
    await expect(page.getByText("Неверный email или пароль")).toBeVisible();
  });

  test("логин через форму ведёт на обзор проектов", async ({ page }) => {
    await uiLogin(page);
    await expect(page.getByRole("heading", { name: "Обзор проектов" })).toBeVisible();
  });

  for (const path of PUBLIC_PAGES) {
    test(`публичная страница ${path} рендерится`, async ({ page }) => {
      const errors = collectPageErrors(page);
      const res = await page.goto(path);
      expect(res?.status(), `${path} должен отдавать 200`).toBe(200);
      await expect(page.locator("h1, h2").first()).toBeVisible();
      expect(errors, `ошибки на ${path}`).toEqual([]);
    });
  }
});

test.describe("smoke: приложение после логина", () => {
  for (const path of APP_PAGES) {
    test(`страница ${path} рендерится без ошибок`, async ({ page }) => {
      const errors = collectPageErrors(page);
      const res = await page.goto(path);
      expect(res?.status(), `${path} должен отдавать 200`).toBe(200);
      await expect(page.locator("h1, h2").first()).toBeVisible();
      expect(errors, `ошибки на ${path}`).toEqual([]);
    });
  }

  test("страницы проекта: обзор, мониторинг, контент, результаты, пайплайны, план", async ({ page, context }) => {
    const projectPath = await openFirstProject(page);
    const suffixes = ["", "/monitoring", "/content", "/results", "/pipelines", "/actions"];
    for (const suffix of suffixes) {
      // При смене страницы браузер отменяет предзагрузку ссылок предыдущего раздела.
      const tab = await context.newPage();
      const errors = collectPageErrors(tab);
      await visitProjectSection(tab, projectPath + suffix);
      expect(errors, `ошибки на ${projectPath}${suffix}`).toEqual([]);
      await tab.close();
    }
  });

  test("из находки открываются карточка страницы и подробный отчёт без горизонтальной прокрутки", async ({ page }) => {
    const projectPath = await openFirstProject(page);
    const findings = page.locator("#findings");
    await expect(findings).toBeVisible();
    const group = findings.locator("button[aria-expanded]").filter({ hasText: /[1-9]\d* стр\./ }).first();
    test.skip(await group.count() === 0, "Для перехода нужна находка с URL в тестовом проекте");
    await group.click();
    const address = findings.locator('a[href*="/pages?url="]').first();
    const url = await address.innerText();
    await address.press("Enter");
    await expect(page).toHaveURL((location) => location.pathname === `${projectPath}/pages` && location.searchParams.get("url") === url);
    await expect(page.getByRole("heading", { name: "Карточка страницы" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Контроль исправлений" }).getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("link", { name: url })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

    await page.locator('article a[href^="/runs/"]').first().click();
    await expect(page.getByText("Потрачено кредитов", { exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });

  test("карточка прогона открывается из списка запусков", async ({ page }) => {
    await page.goto("/runs");
    const runLink = page.locator('a[href^="/runs/"]').first();
    if (await runLink.count()) {
      await runLink.click();
      await expect(page.locator("h1, h2").first()).toBeVisible();
    }
  });

  test("страница инструмента открывается из каталога", async ({ page }) => {
    await page.goto("/tools");
    const firstTool = page.locator('a[href^="/tools/"]').first();
    await expect(firstTool).toBeVisible();
    await firstTool.click();
    await expect(page.locator("h1, h2").first()).toBeVisible();
  });
});

test.describe("smoke: адаптив", () => {
  test("мобильный: меню открывается без горизонтального скролла и возвращает фокус по Escape", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "только mobile-проект");
    await page.goto("/");

    const menu = page.getByRole("dialog", { name: "Меню приложения" });
    const burger = page.getByRole("button", { name: "Открыть меню" });
    await expect(burger).toBeVisible();
    await expect(burger).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeHidden();

    await burger.click();
    await expect(menu).toBeVisible();
    await expect(burger).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("button", { name: "Закрыть меню" })).toBeFocused();

    // Нет горизонтального скролла документа
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "документ не должен скроллиться по горизонтали").toBeLessThanOrEqual(1);

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(burger).toHaveAttribute("aria-expanded", "false");
    await expect(burger).toBeFocused();
  });

  test("мобильный: страницы проекта без горизонтального скролла документа", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "только mobile-проект");
    const projectPath = await openFirstProject(page);
    for (const suffix of ["", "/monitoring", "/content", "/results"]) {
      await visitProjectSection(page, projectPath + suffix);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `горизонтальный скролл на ${projectPath}${suffix}`).toBeLessThanOrEqual(1);
    }
  });
});
