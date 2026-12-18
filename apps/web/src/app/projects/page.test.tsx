// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import ProjectsPage from "./page";

const data = vi.hoisted(() => ({ list: vi.fn(), snapshots: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u1", workspaceId: "w1", role: "user" }) }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: (_workspaceId: string, fn: () => unknown) => fn(),
}));
vi.mock("@seo/db", () => ({ listAccessibleProjects: data.list, listProjectSnapshots: data.snapshots }));
vi.mock("@/components/app-shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/components/project-form", () => ({ default: () => <form aria-label="Новый проект" /> }));

const projects = [
  { id: "critical", name: "Критичный проект", domain: "critical.example", settings: { region: ["Москва"] } },
  { id: "warning", name: "Проект с предупреждением", domain: "warning.example", settings: { region: [] } },
  { id: "healthy", name: "Проект без критичных находок", domain: "healthy.example", settings: { region: ["Казань", "Самара"] } },
  { id: "p-new", name: "Новый проект", domain: "new.example", settings: { region: [] } },
];

const snapshot = (severity: "critical" | "warning" | null) => ({
  capturedAt: "2026-12-13T10:00:00.000Z",
  pages: [],
  findings: severity ? [{ key: severity, ruleId: "test", url: null, severity }] : [],
});

beforeEach(() => {
  data.list.mockReset().mockResolvedValue(projects);
  data.snapshots.mockReset().mockImplementation(async (_db, _actor, id) => {
    if (id === "critical") return [{ label: "Audit snapshot", data: snapshot("critical") }];
    if (id === "warning") return [
      { label: "Audit snapshot", data: snapshot("warning") },
      { label: "Audit snapshot", data: snapshot("critical") },
    ];
    if (id === "healthy") return [{ label: "Audit snapshot", data: snapshot(null) }];
    return [];
  });
});

async function renderPage() {
  const page = await ProjectsPage();
  document.body.innerHTML = renderToStaticMarkup(page);
  return document;
}

it("показывает количество проектов и видимые текстовые статусы последнего аудита", async () => {
  const document = await renderPage();
  expect(document.querySelector("h1")?.textContent).toContain("Проекты");
  expect(document.body.textContent).toContain("4 проекта");
  for (const [id, label] of [
    ["critical", "Есть критичные находки"],
    ["warning", "Есть предупреждения"],
    ["healthy", "Критичных находок нет"],
    ["p-new", "Аудит ещё не запускался"],
  ]) {
    const link = document.querySelector<HTMLAnchorElement>(`a[href="/projects/${id}"]`);
    expect(link?.textContent).toContain(label);
    expect(link?.textContent).toContain(projects.find((project) => project.id === id)?.domain);
  }
  expect(document.body.textContent).toContain("Регион: Москва");
  expect(document.body.textContent).toContain("Регион: Казань, Самара");
});

it("сохраняет пустое состояние и действие создания проекта", async () => {
  data.list.mockResolvedValue([]);
  const document = await renderPage();
  expect(document.body.textContent).toContain("0 проектов");
  expect(document.querySelector('a[href="/projects/new"]')).not.toBeNull();
  expect(document.querySelector('form[aria-label="Новый проект"]')).not.toBeNull();
  expect(data.snapshots).not.toHaveBeenCalled();
});

it.each([
  [0, "0 проектов"],
  [1, "1 проект"],
  [2, "2 проекта"],
  [5, "5 проектов"],
  [11, "11 проектов"],
  [21, "21 проект"],
])("склоняет счётчик для %i доступных проектов", async (count, expected) => {
  data.list.mockResolvedValue(Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    name: `Проект ${index}`,
    domain: `p${index}.example`,
    settings: { region: [] },
  })));

  const document = await renderPage();

  expect(document.body.textContent).toContain(expected);
});
