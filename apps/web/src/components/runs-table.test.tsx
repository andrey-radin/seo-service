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

async function render(items = rows): Promise<void> {
  await act(async () => root.render(createElement(RunsTable, {
    rows: items, hasNext: true,
    filters: { q: "тест", project: "", status: "", page: 2, from: "", to: "" },
    projects: [{ id: "a", name: "Альфа", domain: "one.test" }, { id: "b", name: "Альфа", domain: "two.test" }],
  })));
}

describe("RunsTable", () => {
  it("отправляет фильтры на сервер с первой страницы, различает одинаковые названия", async () => {
    await render();
    expect(runLinks()).toEqual(["/runs/r1", "/runs/r2"]);
    expect(container.textContent).toContain("Альфа");
    expect(container.textContent).toContain("Бета");

    await act(async () => setField("status", "failed"));
    await act(async () => setField("project", "b"));
    expect(container.textContent).toContain("two.test");
    const form = container.querySelector("form")!;
    expect(form.method).toBe("get");
    expect(Object.fromEntries(new FormData(form))).toEqual({ q: "тест", status: "failed", project: "b", from: "", to: "" });
  });

  it("сохраняет запрос в ссылках и позволяет сбросить пустой поиск", async () => {
    await render([]);
    expect(runLinks()).toHaveLength(0);
    expect(container.textContent).toContain("Ничего не найдено");
    expect(container.querySelector('a[href="/runs"]')).not.toBeNull();
    const next = new URL(container.querySelector<HTMLAnchorElement>('a[rel="next"]')!.href);
    expect(next.searchParams.get("q")).toBe("тест");
    expect(next.searchParams.get("page")).toBe("3");
  });
});
