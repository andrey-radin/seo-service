// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import RunsTable, { type RunRowView } from "./runs-table";

/** История запусков: фильтры по статусу, проекту и тексту. */

let root: Root;
let container: HTMLDivElement;

const rows: RunRowView[] = [
  {
    id: "r1",
    toolLabel: "Технические проверки",
    kindLabel: "инструмент",
    status: "done",
    createdAtLabel: "10.12.2026, 12:00",
    durationSec: 12,
    creditsUsed: 1,
    creditsReserved: 2,
    degradations: [],
    projectName: "Альфа",
  },
  {
    id: "r2",
    toolLabel: "Статья",
    kindLabel: "инструмент",
    status: "failed",
    createdAtLabel: "10.12.2026, 11:00",
    durationSec: null,
    creditsUsed: 0,
    creditsReserved: 3,
    degradations: ["llm_timeout"],
    projectName: "Бета",
  },
];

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

function setField(name: string, value: string) {
  const element = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
  if (!element) throw new Error(`Missing field: ${name}`);
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error(`Missing value setter for ${name}`);
  setter.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

function runLinks(): string[] {
  return Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href^="/runs/"]')).map(
    (link) => link.getAttribute("href") ?? "",
  );
}

async function render(): Promise<void> {
  await act(async () => root.render(createElement(RunsTable, { rows })));
}

describe("RunsTable", () => {
  it("показывает проект и фильтрует по статусу", async () => {
    await render();
    expect(runLinks()).toEqual(["/runs/r1", "/runs/r2"]);
    expect(container.textContent).toContain("Альфа");
    expect(container.textContent).toContain("Бета");

    await act(async () => setField("run-status", "failed"));
    expect(runLinks()).toEqual(["/runs/r2"]);
  });

  it("фильтрует по тексту (инструмент или проект)", async () => {
    await render();

    await act(async () => setField("run-search", "альфа"));
    expect(runLinks()).toEqual(["/runs/r1"]);

    await act(async () => setField("run-search", "статья"));
    expect(runLinks()).toEqual(["/runs/r2"]);

    await act(async () => setField("run-search", "несуществующий"));
    expect(runLinks()).toHaveLength(0);
    expect(container.textContent).toContain("Ничего не найдено");
  });
});
