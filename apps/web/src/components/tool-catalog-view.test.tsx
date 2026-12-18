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
  it("совмещает группу, уровень и поиск по ID, сбрасывает фильтры с возвратом фокуса", async () => {
    await render();
    await act(async () => setField("tool-group", "audit"));
    expect(cards()).toEqual(["/tools/tech_checks", "/tools/site_structure"]);
    await act(async () => setField("tool-search", " TECH_CHECKS "));
    expect(cards()).toEqual(["/tools/tech_checks"]);
    await act(async () => setField("tool-tier", "T3"));
    expect(cards()).toEqual([]);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Найдено: 0");
    await act(async () => container.querySelector<HTMLButtonElement>('button[name="reset-filters"]')!.click());
    expect(cards()).toHaveLength(3);
    expect(document.activeElement).toBe(container.querySelector('[name="tool-search"]'));
  });

  it("показывает дополнительные совпадения без раскрытия вручную", async () => {
    const advanced = [{ id: "logs", titleRu: "Логи", descriptionRu: "Анализ", tier: "T2" }];
    await act(async () => root.render(createElement(ToolCatalogView, { groups, advanced })));
    expect(container.querySelector('details:not([open]) a[href="/tools/logs"]')).not.toBeNull();
    await act(async () => setField("tool-tier", "T2"));
    expect(cards()).toEqual(["/tools/logs"]);
    expect(container.querySelector('details:not([open]) a')).toBeNull();
    await act(async () => setField("tool-tier", "all"));
    await act(async () => setField("tool-group", "advanced"));
    expect(cards()).toEqual(["/tools/logs"]);
  });

  it("справка открывается отдельно от ссылки инструмента", async () => {
    await render();
    const help = container.querySelector<HTMLButtonElement>('button[aria-label^="Справка"]')!;
    expect(help.closest("a")).toBeNull();
    await act(async () => help.click());
    const tooltip = container.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(help.getAttribute("aria-describedby")).toBe(tooltip?.id);
  });

  it("закрывает справку и снимает aria-describedby при уходе фокуса по Tab", async () => {
    await render();
    const help = container.querySelector<HTMLButtonElement>('button[aria-label^="Справка"]')!;
    await act(async () => {
      help.focus();
      help.click();
    });
    expect(help.getAttribute("aria-describedby")).not.toBeNull();

    const nextLink = container.querySelector<HTMLAnchorElement>('a[href="/tools/tech_checks"]')!;
    await act(async () => nextLink.focus());

    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    expect(help.getAttribute("aria-describedby")).toBeNull();
  });

  it("показывает количество совпадений и скрывает пустые группы", async () => {
    await render();
    await act(async () => setField("tool-tier", "T3"));
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Найдено: 1");
    expect(container.querySelectorAll("section h2").length).toBe(1);
    expect(container.querySelector("section h2")?.textContent).toBe("Контент (1)");
  });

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
