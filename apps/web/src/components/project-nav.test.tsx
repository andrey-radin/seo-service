// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectNav from "./project-nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/projects/p1/actions" }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("ProjectNav", () => {
  it("marks the current project section active", async () => {
    await act(async () => root.render(createElement(ProjectNav, { projectId: "p1" })));
    const active = container.querySelector('a[href="/projects/p1/actions"]');
    expect(active?.className).toContain("border-success/40");
    expect(active?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('a[href="/projects/p1/results"]')?.getAttribute("aria-current")).toBeNull();
    expect(container.querySelector('a[href="/projects/p1/results"]')).not.toBeNull();
    expect(container.querySelector('a[href="/projects/p1/settings"]')).not.toBeNull();
  });
});
