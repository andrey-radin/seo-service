// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { NotFoundError } from "@seo/db";
import PageCard from "./page";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u", workspaceId: "w", role: "user" }) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}), withWorkspace: (_id: string, fn: () => unknown) => fn() }));
vi.mock("@seo/db", () => ({ getProjectPageAudit: load, NotFoundError: class extends Error {} }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("404"); } }));

const url = "https://example.org/path?q=1&city=2";
const problem = { severity: "critical", ruleId: "title_missing" };
const first = { id: "first", finishedAt: new Date("2026-10-01T23:15Z"), page: null, findings: [problem] };
const last = {
  id: "last", finishedAt: new Date("2026-10-03T04:30Z"), findings: [],
  page: { status: 200, finalUrl: url, meta: { title: "Каталог", checkedRuleIds: ["title_missing"], truncated: false, bytes: 120 } },
};
const task = { id: "task", title: "Добавить заголовок", status: "done", ruleId: "title_missing" };

beforeEach(() => { load.mockReset(); });

async function render(value: string | string[] = url) {
  const page = await PageCard({ params: Promise.resolve({ projectId: "p" }), searchParams: Promise.resolve({ url: value }) });
  document.body.innerHTML = renderToStaticMarkup(page);
  return document.body;
}

it("показывает факты страницы, результат по правилу и ссылки на оба запуска в МСК", async () => {
  load.mockResolvedValue({ audits: [last, first], tasks: [task] });
  const body = await render();
  expect(load).toHaveBeenCalledWith({}, { userId: "u", workspaceId: "w", role: "user" }, "p", url);
  expect(body.textContent).toContain(url);
  expect(body.textContent).toContain("Каталог");
  expect(body.textContent).toContain("Отсутствует Title");
  expect(body.textContent).toContain("Исправлено");
  expect(body.textContent).toContain(task.title);
  expect(body.querySelector('a[href="/runs/first"]')?.textContent).toContain("02.10.2026, 02:15");
  expect(body.querySelector('a[href="/runs/last"]')?.textContent).toContain("03.10.2026, 07:30");
});

it("не подтверждает пропущенную страницу, даже если исполнитель закрыл задачу", async () => {
  load.mockResolvedValue({ audits: [{ ...last, page: null }, first], tasks: [task] });
  const body = await render();
  expect(body.textContent).toContain("Готово");
  expect(body.textContent).toContain("Исправление не подтверждено");
  expect(body.textContent).not.toContain("Исправлено");
});

it("различает задачу без аудита и единственную проверку с находкой", async () => {
  load.mockResolvedValueOnce({ audits: [], tasks: [task] }).mockResolvedValueOnce({ audits: [first], tasks: [] });
  expect((await render()).textContent).toContain("Завершённых аудитов пока нет");
  const body = await render();
  expect(body.textContent).toContain("Отсутствует Title");
  expect(body.textContent).toContain("Нет предыдущего аудита");
  expect(body.textContent).not.toContain("Исправлено");
});

it("возвращает 404 для неверного ввода, неизвестной страницы и недоступного проекта", async () => {
  await expect(render([url, url])).rejects.toThrow("404");
  await expect(render("file:///test")).rejects.toThrow("404");
  expect(load).not.toHaveBeenCalled();
  load.mockResolvedValueOnce(null).mockRejectedValueOnce(new NotFoundError());
  await expect(render()).rejects.toThrow("404");
  await expect(render()).rejects.toThrow("404");
  load.mockRejectedValueOnce(new Error("offline"));
  await expect(render()).rejects.toThrow("offline");
});
