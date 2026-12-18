// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectManagementActions from "./project-management-actions";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router.push.mockReset();
  router.refresh.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ProjectManagementActions", () => {
  it("queues export from the project and requires the exact domain before delete", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ runId: "run-1" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(createElement(ProjectManagementActions, {
        projectId: "11111111-1111-4111-8111-111111111111",
        domain: "wolfrus.ru",
      }));
    });
    const exportButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Экспортировать"));
    if (!exportButton) throw new Error("Missing export button");
    await act(async () => exportButton.click());
    expect(fetchMock).toHaveBeenCalledWith("/api/runs", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ kind: "tool", id: "project_export", projectId: "11111111-1111-4111-8111-111111111111", input: { projectId: "11111111-1111-4111-8111-111111111111", includeEvidence: false } }),
    }));

    const deleteButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Удалить проект"));
    if (!deleteButton) throw new Error("Missing delete button");
    expect(deleteButton.disabled).toBe(true);
    const input = container.querySelector("input");
    if (!input) throw new Error("Missing domain confirmation input");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "wrong.ru");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(deleteButton.disabled).toBe(true);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "wolfrus.ru");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(deleteButton.disabled).toBe(false);
  });
});
