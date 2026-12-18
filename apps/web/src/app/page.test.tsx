// @vitest-environment jsdom
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import HomePage from "./page";

const data = vi.hoisted(() => ({
  projects: vi.fn(), runs: vi.fn(), tasks: vi.fn(),
  user: vi.fn(), hasUsers: vi.fn(), workspace: vi.fn(),
}));
vi.mock("@seo/db", () => ({
  hasAnyUser: data.hasUsers,
  listAccessibleProjects: data.projects,
  listProjectRuns: data.runs,
  listTodoTasks: data.tasks,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withSystem: (fn: () => unknown) => fn(),
  withWorkspace: data.workspace,
}));
vi.mock("@/lib/session", () => ({ getCurrentUser: data.user }));
vi.mock("@/components/app-shell", () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("@/components/project-form", () => ({ default: () => <form aria-label="Первый проект" /> }));

const projects = [
  { id: "p1", name: "Альфа", domain: "alpha.test" },
  { id: "p2", name: "Бета", domain: "beta.test" },
  { id: "p3", name: "Гамма", domain: "gamma.test" },
  { id: "p4", name: "Дельта", domain: "delta.test" },
];

function run(day: number, status = "done") {
  return { id: `r${day}`, status, toolId: "quick_audit", createdAt: new Date(Date.UTC(2026, 11, day)) };
}

beforeEach(() => {
  data.hasUsers.mockReset().mockReturnValue(true);
  data.user.mockReset().mockReturnValue({ id: "u1", workspaceId: "w1", role: "user" });
  data.workspace.mockReset().mockImplementation((_id, fn) => fn());
  data.projects.mockReset().mockResolvedValue(projects);
  data.runs.mockReset().mockResolvedValue([]);
  data.tasks.mockReset().mockResolvedValue([]);
});

async function renderHome() {
  return new DOMParser().parseFromString(renderToStaticMarkup(await HomePage()), "text/html");
}

it("показывает причины по проблемным проектам, не считает отмену ошибкой и сортирует проекты", async () => {
  data.projects.mockResolvedValue([...projects].reverse());
  data.runs.mockImplementation((_db, projectId) => ({
    p1: [run(1, "failed")],
    p3: [run(3, "cancelled")],
    p4: [run(4, "failed"), run(2, "failed")],
  }[String(projectId)] ?? []));
  data.tasks.mockImplementation((_db, projectId) => projectId === "p2" ? [
    { id: "a1", titleRu: "Проверить канонические URL", priority: 1, status: "in_progress", dueDate: null },
    { id: "a2", titleRu: "Закрытая задача", priority: 2, status: "done", dueDate: null },
  ] : []);

  const document = await renderHome();
  const attention = document.querySelector('[aria-labelledby="home-attention"]');
  expect([...attention!.querySelectorAll('a[href^="/projects/"]:not([href$="/actions"])')].map((a) => a.textContent)).toEqual([
    "Дельта", "Альфа", "Бета",
  ]);
  expect(attention!.textContent).toContain("Проверить канонические URL");
  expect([...document.querySelectorAll("dt")].map((term) => [term.textContent, term.nextElementSibling?.textContent])).toEqual([
    ["Доступные проекты", "4"], ["Открытые исправления", "1"], ["Ошибки запусков", "3"],
  ]);
});

it("ограничивает выборку запусками доступных проектов, до десяти на каждый", async () => {
  const stored = Array.from({ length: 11 }, (_, index) => run(12 - index, index === 10 ? "failed" : "done"));
  data.runs.mockImplementation((_db, id, limit) => id === "p1" ? stored.slice(0, limit) : []);

  const document = await renderHome();
  expect(data.projects).toHaveBeenCalledWith({}, { userId: "u1", workspaceId: "w1", role: "user" });
  expect(data.workspace.mock.calls.map(([id]) => id)).toEqual(["w1", "w1"]);
  expect(data.runs.mock.calls.map(([, id, limit]) => [id, limit])).toEqual([["p1", 10], ["p2", 10], ["p3", 10], ["p4", 10]]);
  expect(data.tasks.mock.calls.map(([, id]) => id)).toEqual(["p1", "p2", "p3", "p4"]);
  expect(document.body.textContent).toContain("Нет открытых исправлений и ошибок в недавних запусках.");
});

it.each([true, false])("не читает проекты без сессии (система настроена: %s)", async (hasUsers) => {
  data.hasUsers.mockReturnValue(hasUsers);
  data.user.mockReturnValue(null);
  const document = await renderHome();
  expect(document.querySelector(`a[href="${hasUsers ? "/login" : "/setup"}"]`)).not.toBeNull();
  expect(data.workspace).not.toHaveBeenCalled();
  expect(data.projects).not.toHaveBeenCalled();
  expect(data.runs).not.toHaveBeenCalled();
  expect(data.tasks).not.toHaveBeenCalled();
});

it("показывает пять последних запусков по всем проектам со ссылками и статусами", async () => {
  data.runs.mockImplementation((_db, projectId) => ({
    p1: [run(6, "cancelled"), run(4), run(2)], p2: [run(5), run(3), run(1)],
  }[String(projectId)] ?? []));

  const document = await renderHome();
  const recent = document.querySelector('[aria-labelledby="home-recent-runs"]');
  expect([...recent!.querySelectorAll('a[href^="/runs/"]')].map((a) => a.getAttribute("href"))).toEqual([
    "/runs/r6", "/runs/r5", "/runs/r4", "/runs/r3", "/runs/r2",
  ]);
  expect(recent!.textContent).toMatch(/отменён/i);
  expect(recent!.textContent).toContain("Бета");
  expect(recent!.querySelector('a[href="/runs"]')).not.toBeNull();
});

it("различает отсутствие записей и отсутствие проектов", async () => {
  const document = await renderHome();
  expect(document.body.textContent).toContain("Нет открытых исправлений и ошибок в недавних запусках.");
  expect(document.body.textContent).toContain("Запусков пока нет.");

  data.projects.mockResolvedValue([]);
  const empty = await renderHome();
  expect(empty.querySelector('form[aria-label="Первый проект"]')).not.toBeNull();
  expect(empty.querySelector('[aria-labelledby="home-attention"]')).toBeNull();
  expect([...empty.querySelectorAll("main > nav a")].map((a) => a.getAttribute("href"))).toEqual([
    "/projects/new", "/scenarios/quick_audit", "/scenarios/semantics",
  ]);
});
