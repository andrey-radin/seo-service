// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ProjectResults from "./project-results";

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

describe("ProjectResults", () => {
  it("filters runs and reports by user query", async () => {
    await act(async () => root.render(createElement(ProjectResults, {
      runs: [
        { id: "r1", title: "Быстрый аудит", kind: "pipeline", status: "done", createdAt: "2026-11-29T10:00:00.000Z", creditsUsed: 10, degradations: [] },
        { id: "r2", title: "Wordstat", kind: "tool", status: "failed", createdAt: "2026-11-29T11:00:00.000Z", creditsUsed: 0, degradations: ["source_unavailable"] },
      ],
      reports: [
        { id: "rep1", title: "Быстрый аудит", format: "xlsx", createdAt: "2026-11-29T10:01:00.000Z", path: "/reports/audit.xlsx", evidenceComplete: true },
      ],
    })));
    expect(container.textContent).toContain("Wordstat");
    const input = container.querySelector("input");
    if (!input) throw new Error("Missing search input");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "wordstat");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Wordstat");
    expect(container.textContent).not.toContain("Быстрый аудит");
  });
});
