// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FindingsPanel, { type FindingsPanelItem } from "./findings-panel";

/** Находки: группировка по правилу, счётчик страниц, раскрытие по клику. */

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

const findings: FindingsPanelItem[] = [
  { ruleId: "canonical_missing", critical: 3, warning: 0, info: 0, pages: 2, criticalPages: 2, warningPages: 0, infoPages: 0 },
  { ruleId: "h1_missing", critical: 0, warning: 1, info: 0, pages: 1, criticalPages: 0, warningPages: 1, infoPages: 0 },
];

async function render(items = findings, loadUrls = vi.fn(async (_rule: string, _filter: string, _offset: number) => ["https://example.com/a", "https://example.com/b"])) {
  await act(async () => {
    root.render(createElement(FindingsPanel, { projectId: "p1", findings: items, loadUrls }));
  });
  return loadUrls;
}

function groupButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((entry) =>
    entry.textContent?.includes(label),
  );
  if (!button) throw new Error(`Нет кнопки с текстом «${label}»`);
  return button;
}

describe("FindingsPanel", () => {
  it("после повторной отрисовки не дублирует загруженные страницы", async () => {
    await render();
    await act(async () => groupButton("Отсутствует canonical").click());
    await render();
    expect(container.querySelectorAll("li li")).toHaveLength(2);
  });

  it("повторяет запрос после ошибки с выбранной важностью", async () => {
    const load = await render();
    load.mockRejectedValueOnce(new Error("offline"));
    await act(async () => groupButton("критичные:").click());
    await act(async () => groupButton("Отсутствует canonical").click());
    await act(async () => groupButton("Повторить").click());
    expect(load).toHaveBeenLastCalledWith("canonical_missing", "critical", 0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll("li li")).toHaveLength(2);
  });
  it("группирует находки по правилу и считает затронутые страницы", async () => {
    const load = await render();
    expect(load).not.toHaveBeenCalled();
    expect(container.textContent).toContain("все (4)");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.textContent).toContain("Отсутствует canonical");
    expect(container.textContent).toContain("2 стр.");
    expect(container.textContent).not.toContain("https://example.com/a");
  });

  it("клик по группе раскрывает список страниц", async () => {
    await render();
    await act(async () => groupButton("Отсутствует canonical").click());
    expect(container.textContent).toContain("https://example.com/a");
    expect(container.textContent).toContain("https://example.com/b");
  });

  it("открывает карточку URL с параметрами, оставляет обычный текст без ссылки", async () => {
    const url = "https://example.org/путь?a=1&b=2+3#section";
    await render(findings, vi.fn(async () => [url, "нет адреса"]));
    await act(async () => groupButton("Отсутствует canonical").click());
    const links = container.querySelectorAll<HTMLAnchorElement>("li li a");
    expect(links).toHaveLength(1);
    expect(links[0]?.pathname).toBe("/projects/p1/pages");
    expect(new URL(links[0]!.href).searchParams.get("url")).toBe(url);
    expect(container.textContent).toContain("нет адреса");
  });

  it("фильтр по важности оставляет только группы этой важности", async () => {
    await render();
    const chip = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((entry) =>
      entry.textContent?.includes("предупреждения:"),
    );
    if (!chip) throw new Error("Нет чипа фильтра");
    await act(async () => chip.click());
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.textContent).toContain("Отсутствует H1");
    expect(container.textContent).not.toContain("Отсутствует canonical");
  });

  it("в раскрытой группе показывает не больше 20 страниц", async () => {
    const urls = Array.from({ length: 25 }, (_, index) => `https://example.com/${index}`);
    const load = vi.fn(async (_rule: string, _filter: string, offset: number) => urls.slice(offset, offset + 20));
    await render([{ ...findings[1]!, warning: 25, pages: 25, warningPages: 25 }], load);
    await act(async () => groupButton("Отсутствует H1").click());
    expect(container.textContent).toContain("ещё 5");
    expect(container.textContent).not.toContain("https://example.com/24");
    await act(async () => groupButton("ещё 5").click());
    expect(load).toHaveBeenLastCalledWith("h1_missing", "all", 20);
    expect(container.textContent).toContain("https://example.com/24");
  });
});
