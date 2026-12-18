// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionView } from "@/lib/actions";
import ActionsList from "./actions-list";
import { FeedbackProvider } from "./ui/feedback";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router.refresh.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const action: ActionView = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Исправить alt изображения",
  ruleId: "img_alt_missing",
  scope: "site",
  priority: 72.5,
  affected: ["https://wolfrus.ru/", "https://wolfrus.ru/blog/"],
  status: "open",
  assigneeId: null,
  dueDate: null,
  sourceKind: "audit",
  firstSeenRun: null,
  lastSeenRun: null,
  updatedAt: "2026-11-29T10:00:00.000Z",
};

describe("ActionsList", () => {
  it("shows one root-cause action with affected URL count and updates status", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ action: { ...action, status: "in_progress" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(createElement(FeedbackProvider, null, createElement(ActionsList, {
        projectId: "22222222-2222-4222-8222-222222222222",
        initialActions: [action],
        assignees: [],
      })));
    });
    expect(container.textContent).toContain("Исправить alt изображения");
    expect(container.textContent).toContain("2 URL");
    const links = container.querySelectorAll<HTMLAnchorElement>("details li:first-child a");
    expect([...links].some((link) => link.href === action.affected[0] && link.target === "_blank")).toBe(true);
    const card = [...links].find((link) => link.pathname === "/projects/22222222-2222-4222-8222-222222222222/pages");
    expect(card && new URL(card.href).searchParams.get("url")).toBe(action.affected[0]);
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((entry) => entry.textContent === "В работу");
    if (!button) throw new Error("Missing status button");
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/22222222-2222-4222-8222-222222222222/actions/11111111-1111-4111-8111-111111111111",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "in_progress" }) }),
    );
    expect(router.refresh).toHaveBeenCalled();
  });
});
