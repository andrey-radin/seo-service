// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ProjectPage from "./page";

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u", workspaceId: "w" }) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}), withWorkspace: (_: string, run: () => unknown) => run() }));
vi.mock("@seo/db", () => {
  const empty = async () => [];
  return {
    listProjectRuns: empty, listProjectKeywordSets: empty, listProjectClusters: empty,
    listTodoTasks: empty, listProjectReports: empty, listProjectCompetitors: empty,
    listNeuroMetricsDaily: empty, listNeuroEngineHealth: empty, listTrafficDaily: empty,
    listPositionSnapshots: empty, listContentSchedules: empty, listAiChecks: empty,
    getProjectDomain: async () => "example.org",
    getLatestRunWithFindings: async () => null,
    getLatestRunWithScores: async () => ({ id: "partial", status: "partial", createdAt: new Date() }),
    listRunScores: async () => [{ kind: "geo", scope: "site", value: 75 }],
  };
});

async function renderOverview() {
  const page = await ProjectPage({ params: Promise.resolve({ projectId: "p1" }) });
  document.body.innerHTML = renderToStaticMarkup(page);
}

it("не выдаёт отдельную оценку за завершённый аудит без проблем", async () => {
  await renderOverview();
  expect(document.body.textContent).not.toContain("проблем не найдено");
  const label = [...document.querySelectorAll("div")].find((el) => el.textContent === "Критичные");
  expect(label?.nextElementSibling?.textContent).toBe("—");
});

it("все якоря доступны для фокуса даже во время загрузки источников", async () => {
  await renderOverview();
  const links = document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Разделы обзора"] a');
  expect(links).toHaveLength(10);
  for (const link of links) {
    const section = document.querySelector<HTMLElement>(link.hash);
    section?.focus();
    expect(document.activeElement === section, link.hash).toBe(true);
  }
});
