// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminNav from "./admin-nav";

let root: Root;
let container: HTMLDivElement;

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/queue" }));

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

describe("AdminNav", () => {
  it("помечает текущий раздел и не помечает остальные", async () => {
    await act(async () => root.render(createElement(AdminNav)));

    const active = container.querySelector('a[href="/admin/queue"]');
    expect(active?.getAttribute("aria-current")).toBe("page");
    const overview = container.querySelector('a[href="/admin"]');
    expect(overview).not.toBeNull();
    expect(overview?.getAttribute("aria-current")).toBeNull();
  });
});
