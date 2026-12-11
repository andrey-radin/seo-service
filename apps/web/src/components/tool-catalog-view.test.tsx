// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ToolCatalogView, { type ToolGroupData } from "./tool-catalog-view";

/** Каталог инструментов: поиск по названию/описанию и фильтр по уровню. */

let root: Root;
let container: HTMLDivElement;

const groups: ToolGroupData[] = [
  {
    id: "audit",
    title: "Аудит сайта",
    description: "Технические ошибки",
    tools: [
      { id: "tech_checks", titleRu: "Технические проверки", descriptionRu: "Ошибки кода и разметки", tier: "T1" },
      { id: "site_structure", titleRu: "Структура сайта", descriptionRu: "Карта разделов", tier: "T1" },
    ],
  },
  {
    id: "content",
    title: "Контент",
    description: "Тексты",
    tools: [{ id: "seo_article", titleRu: "Статья", descriptionRu: "Генерация текста", tier: "T3" }],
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

function cards(): string[] {
  return Array.from(container.querySelectorAll<HTMLAnchorElement>('a[href^="/tools/"]')).map(
    (link) => link.getAttribute("href") ?? "",
  );
}

async function render(): Promise<void> {
  await act(async () => root.render(createElement(ToolCatalogView, { groups, advanced: [] })));
}

describe("ToolCatalogView", () => {
  it("находит инструменты по названию и описанию", async () => {
    await render();
    expect(cards()).toHaveLength(3);

    await act(async () => setField("tool-search", "текста"));
    expect(cards()).toEqual(["/tools/seo_article"]);

    await act(async () => setField("tool-search", "карта"));
    expect(cards()).toEqual(["/tools/site_structure"]);
  });

  it("фильтрует по уровню и сообщает об отсутствии совпадений", async () => {
    await render();

    await act(async () => setField("tool-tier", "T3"));
    expect(cards()).toEqual(["/tools/seo_article"]);

    await act(async () => setField("tool-search", "нет такого"));
    expect(cards()).toHaveLength(0);
    expect(container.textContent).toContain("Ничего не найдено");
  });
});
