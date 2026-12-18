// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";
import RunDetailPage from "./page";

const run = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111", initiatedBy: "u", projectId: null,
  status: "done", creditsUsed: 12, creditsReserved: 2, createdAt: new Date("2026-12-01T21:30Z"),
  kind: "tool", toolId: null as string | null, manifest: {} as Record<string, unknown>,
}));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u" }) }));
vi.mock("@/lib/db", () => ({
  withWorkspace: (_id: string, fn: () => unknown) => fn(),
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({
    limit: () => [run], orderBy: () => [],
  }) }) }) }),
}));
vi.mock("@seo/db", async (original) => ({ ...await original<typeof DbModule>(), listWorkerHeartbeats: async () => [] }));
vi.mock("@/components/app-shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/components/auto-refresh", () => ({ default: () => null }));

async function renderRun(toolId: string | null, manifest = {}) {
  Object.assign(run, { toolId, manifest });
  document.body.innerHTML = renderToStaticMarkup(await RunDetailPage({ params: Promise.resolve({ runId: run.id }) }));
}

it.each([
  ["pipeline:quick_audit", "Быстрый аудит"],
  ["serp_position_check", "Точечная проверка позиции"],
  [null, "Запуск · инструмент"],
  ["retired_tool", "Запуск · инструмент"],
])("показывает читаемое название для %s и отделяет резерв от расхода", async (id, title) => {
  await renderRun(id);
  expect(document.querySelector("h1")?.textContent).toBe(title);
  expect(document.body.textContent).toContain("Потрачено кредитов12");
  expect(document.body.textContent).toContain("В резерве2");
  expect(document.body.textContent).toContain("02.12.2026, 00:30");
  expect(document.body.textContent).not.toContain("SERP: источники результатов");
});

it("сохраняет результаты поиска вместе с другими результатами", async () => {
  await renderRun("serp_position_check", { serp: [{ query: "обувь", status: "ok", organicPosition: 7 }], textAnalysis: { words: 120 } });
  expect(document.querySelector("table")?.textContent).toContain("обувь");
  expect(document.body.textContent).toContain("Анализ текста");
});
