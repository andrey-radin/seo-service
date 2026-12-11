// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FeedbackProvider, useFeedback } from "./feedback";

let root: Root;
let container: HTMLDivElement;
let result: boolean | string | null = null;

function Consumer() {
  const feedback = useFeedback();
  return createElement(
    "div",
    null,
    createElement("button", { id: "toast", onClick: () => feedback.toast("Сохранено") }, "toast"),
    createElement(
      "button",
      {
        id: "confirm",
        onClick: () => {
          void feedback.confirm({ title: "Удалить?", confirmLabel: "Удалить" }).then((ok) => {
            result = ok;
          });
        },
      },
      "confirm",
    ),
    createElement(
      "button",
      {
        id: "prompt",
        onClick: () => {
          void feedback.prompt({ title: "Причина?" }).then((value) => {
            result = value;
          });
        },
      },
      "prompt",
    ),
  );
}

function click(selector: string): void {
  const element = container.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Нет элемента ${selector}`);
  element.click();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  result = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(): Promise<void> {
  await act(async () => root.render(createElement(FeedbackProvider, null, createElement(Consumer))));
}

describe("FeedbackProvider", () => {
  it("показывает тост и закрывает его", async () => {
    await render();
    await act(async () => click("#toast"));
    expect(container.textContent).toContain("Сохранено");

    const close = container.querySelector<HTMLButtonElement>('button[aria-label="Закрыть"]');
    if (!close) throw new Error("Нет кнопки закрытия тоста");
    await act(async () => close.click());
    expect(container.textContent).not.toContain("Сохранено");
  });

  it("confirm возвращает true по подтверждению", async () => {
    await render();
    await act(async () => click("#confirm"));
    expect(container.textContent).toContain("Удалить?");

    const confirmButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Удалить",
    );
    if (!confirmButton) throw new Error("Нет кнопки подтверждения");
    await act(async () => confirmButton.click());
    expect(result).toBe(true);
  });

  it("prompt возвращает введённое значение", async () => {
    await render();
    await act(async () => click("#prompt"));

    const input = container.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("Нет поля ввода");
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setValue?.call(input, "текст причины");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const confirmButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Подтвердить",
    );
    if (!confirmButton) throw new Error("Нет кнопки подтверждения");
    await act(async () => confirmButton.click());
    expect(result).toBe("текст причины");
  });
});
