// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotificationsPanel from "./notifications-panel";

/** Уведомления доступны с клавиатуры: элемент ленты — кнопка с понятной меткой. */

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  close = vi.fn();
}

const unreadItem = {
  id: "n1",
  kind: "run_finished",
  severity: "info",
  titleRu: "Проверка завершена",
  bodyRu: "Найдено 3 замечания",
  actionRequired: false,
  readAt: null as string | null,
  createdAt: "2026-01-01T10:00:00.000Z",
  projectId: null as string | null,
  entityType: "run" as string | null,
  entityId: "run-1" as string | null,
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ items: [unreadItem] }) }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(): Promise<void> {
  await act(async () => root.render(createElement(NotificationsPanel)));
}

describe("NotificationsPanel", () => {
  it("показывает уведомление кнопкой и отмечает прочитанным по нажатию", async () => {
    await render();

    const button = container.querySelector<HTMLButtonElement>("li button");
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("Проверка завершена");
    expect(button?.getAttribute("aria-label")).toContain("не прочитано");

    await act(async () => {
      button?.click();
    });

    const markRead = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(markRead).toBeTruthy();
    expect(String(markRead?.[1]?.body)).toContain("n1");
    expect(container.querySelector("li button")?.getAttribute("aria-label")).toContain("прочитано");
    expect(container.querySelector("li button")?.getAttribute("aria-label")).not.toContain("не прочитано");
  });

  it("показывает время в МСК и ссылку на объект уведомления", async () => {
    await render();

    expect(container.textContent).toContain("01.01.2026, 13:00");
    const link = container.querySelector<HTMLAnchorElement>('li a[href="/runs/run-1"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain("Открыть");
  });
});
