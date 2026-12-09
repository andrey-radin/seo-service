// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  { id: "1", ruleId: "canonical_missing", severity: "critical", url: "https://example.com/a" },
  { id: "2", ruleId: "canonical_missing", severity: "critical", url: "https://example.com/b" },
  { id: "3", ruleId: "h1_missing", severity: "warning", url: "https://example.com/c" },
];

async function render(items: FindingsPanelItem[] = findings): Promise<void> {
  await act(async () => {
    root.render(createElement(FindingsPanel, { findings: items }));
  });
}

function groupButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((entry) =>
    entry.textContent?.includes(label),
  );
  if (!button) throw new Error(`Нет кнопки с текстом «${label}»`);
  return button;
}

describe("FindingsPanel", () => {
  it("группирует находки по правилу и считает затронутые страницы", async () => {
    await render();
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
    const many: FindingsPanelItem[] = Array.from({ length: 25 }, (_, index) => ({
      id: `f-${index}`,
      ruleId: "h1_missing",
      severity: "warning",
      url: `https://example.com/${index}`,
    }));
    await render(many);
    await act(async () => groupButton("Отсутствует H1").click());
    expect(container.textContent).toContain("ещё 5");
    expect(container.textContent).not.toContain("https://example.com/24");
  });
});
