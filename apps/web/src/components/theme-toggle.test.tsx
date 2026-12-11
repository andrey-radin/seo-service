// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ThemeToggle from "./theme-toggle";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  document.documentElement.dataset.theme = "dark";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
});

describe("ThemeToggle", () => {
  it("переключает тему и сохраняет выбор", async () => {
    await act(async () => root.render(createElement(ThemeToggle)));
    const button = container.querySelector("button");
    if (!button) throw new Error("Нет кнопки переключения темы");

    await act(async () => button.click());
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("seo-theme")).toBe("light");

    await act(async () => button.click());
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("seo-theme")).toBe("dark");
  });
});
