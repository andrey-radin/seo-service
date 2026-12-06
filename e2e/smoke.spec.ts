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
  await page.getByRole("button", { name: "Войти" }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

/** Первая ссылка на проект с главной — реальный projectId из данных. */
async function firstProjectId(page: Page): Promise<string> {
  await page.goto("/");
  const href = await page.locator('a[href^="/projects/"]').first().getAttribute("href");
  expect(href, "на главной должна быть ссылка на проект").toBeTruthy();
  return href!.split("/")[2]!;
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

  test("страницы проекта: обзор, мониторинг, контент, результаты, пайплайны, план", async ({ page }) => {
    const projectId = await firstProjectId(page);
    const suffixes = ["", "/monitoring", "/content", "/results", "/pipelines", "/actions"];
    for (const suffix of suffixes) {
      const errors = collectPageErrors(page);
      const res = await page.goto(`/projects/${projectId}${suffix}`);
      expect(res?.status(), `проект${suffix} должен отдавать 200`).toBe(200);
      await expect(page.locator("h1, h2").first()).toBeVisible();
      expect(errors, `ошибки на /projects/${projectId}${suffix}`).toEqual([]);
    }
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
  test("мобильный: бургер выдвигает сайдбар, нет горизонтального скролла", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "только mobile-проект");
    await page.goto("/");

    const aside = page.locator("aside");
    const burger = page.getByRole("button", { name: "Открыть меню" });
    await expect(burger).toBeVisible();
    // Панель за экраном: x координата отрицательная
    expect((await aside.boundingBox())!.x).toBeLessThan(0);

    await burger.click();
    // «Закрыть меню» — и бургер, и крестик внутри панели: берём первый.
    await expect(page.getByRole("button", { name: "Закрыть меню" }).first()).toBeVisible();
    // Панель выезжает с transition 200ms — ждём конца анимации.
    await expect
      .poll(async () => (await aside.boundingBox())!.x, { timeout: 2000 })
      .toBeGreaterThanOrEqual(0);

    // Нет горизонтального скролла документа
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "документ не должен скроллиться по горизонтали").toBeLessThanOrEqual(1);
  });

  test("мобильный: страницы проекта без горизонтального скролла документа", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "только mobile-проект");
    const projectId = await firstProjectId(page);
    for (const suffix of ["", "/monitoring", "/content", "/results"]) {
      await page.goto(`/projects/${projectId}${suffix}`);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `горизонтальный скролл на /projects/${projectId}${suffix}`).toBeLessThanOrEqual(1);
    }
  });
});
