// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunFormSpec } from "@/lib/run-form-spec";
import RunForm from "./run-form";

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

const spec: RunFormSpec = {
  kind: "tool",
  id: "test_tool",
  titleRu: "Тест",
  descriptionRu: "Тест",
  acceptsProject: true,
  fields: [],
};

const projects = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Первый", domain: "one.ru", regions: ["213"] },
  { id: "22222222-2222-4222-8222-222222222222", name: "Второй", domain: "two.ru", regions: ["2"] },
];

describe("RunForm project context", () => {
  it("preselects the requested project and returns to its results", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ runId: "run-1" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      root.render(createElement(RunForm, {
        spec,
        projects,
        regions: [],
        keywordSetsByProject: {},
        promptSetsByProject: {},
        initialProjectId: projects[1]!.id,
        redirectTo: `/projects/${projects[1]!.id}/results`,
      }));
    });
    const select = container.querySelector("select");
    expect(select?.value).toBe(projects[1]!.id);
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!submit) throw new Error("Missing submit button");
    await act(async () => submit.click());
    expect(fetchMock).toHaveBeenCalledWith("/api/runs", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ kind: "tool", id: "test_tool", projectId: projects[1]!.id, input: { projectId: projects[1]!.id } }),
    }));
    expect(router.push).toHaveBeenCalledWith(`/projects/${projects[1]!.id}/results`);
  });
});
