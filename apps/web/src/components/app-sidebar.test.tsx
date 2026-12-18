// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppSidebar, { type SidebarProject, type SidebarUser } from "./app-sidebar";

const navigation = vi.hoisted(() => ({ pathname: "/tools/audit" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

const projects: SidebarProject[] = [{ id: "p1", name: "Проект 1", domain: "example.org" }];
const regularUser: SidebarUser = { id: "u1", name: "Пользователь", role: "user" };
let root: Root;
let container: HTMLDivElement;

async function click(element: Element | null) {
  if (!element) throw new Error("Ожидаемый элемент не найден");
  await act(async () => element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
}

beforeEach(() => {
  navigation.pathname = "/tools/audit";
  vi.stubGlobal("matchMedia", () => new EventTarget());
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.open = true; },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value(this: HTMLDialogElement) { this.open = false; },
  });
  container = document.createElement("div");
  container.addEventListener("click", (event) => event.preventDefault());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AppSidebar", () => {
  it("помечает вложенный маршрут и оставляет только его ссылку активной", async () => {
    navigation.pathname = "/tools/audit";
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));

    const current = container.querySelector('a[href="/tools"]');
    expect(current?.getAttribute("aria-current")).toBe("page");
    expect(current?.className).toContain("bg-muted");
    expect(container.querySelectorAll('nav a[aria-current="page"]')).toHaveLength(1);
  });

  it("не считает похожий префикс другого маршрута активным", async () => {
    navigation.pathname = "/toolsmith/audit";
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    expect(container.querySelectorAll('nav a[aria-current="page"]')).toHaveLength(0);
  });

  it("показывает группы на русском, а пункт админки — только администратору", async () => {
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    expect(container.textContent).toContain("Обзор");
    expect(container.textContent).toContain("Инструменты и анализ");
    expect(container.textContent).not.toContain("Администрирование");
    expect(container.querySelector('a[href="/admin"]')).toBeNull();

    await act(async () => root.render(createElement(AppSidebar, {
      user: { ...regularUser, role: "admin" }, projects,
    })));
    expect(container.querySelector('a[href="/admin"]')).not.toBeNull();
  });

  it("закрывает мобильное меню по Escape и возвращает фокус кнопке открытия", async () => {
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    const trigger = container.querySelector<HTMLButtonElement>("#app-menu-toggle");
    trigger?.focus();
    await click(trigger ?? null);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(container.querySelector('aside button[aria-label="Закрыть меню"]'));

    await act(async () => container.querySelector("dialog[open]")!.dispatchEvent(new Event("cancel")));
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("закрывает мобильное меню по нажатию на фон", async () => {
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    await click(container.querySelector("#app-menu-toggle"));
    await click(container.querySelector('dialog[open]'));
    expect(container.querySelector("#app-menu-toggle")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("сбрасывает мобильное меню при переходе на широкий экран", async () => {
    const media = new EventTarget();
    vi.stubGlobal("matchMedia", () => media);
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    await click(container.querySelector("#app-menu-toggle"));
    await act(async () => media.dispatchEvent(new Event("change")));
    expect(container.querySelector("#app-menu-toggle")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("различает p1 и p10 и возвращает фокус после выбора ссылки", async () => {
    navigation.pathname = "/projects/p10/actions";
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser,
      projects: [...projects, { id: "p10", name: "Десятый", domain: "example.net" }],
    })));
    const trigger = container.querySelector("#app-menu-toggle");
    await click(trigger);
    expect(container.querySelector("#project-switcher")?.textContent).toContain("Десятый");
    await click(container.querySelector('nav a[href="/runs"]'));
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("объявляет состояние переключателя проектов и закрывает его после выбора", async () => {
    await act(async () => root.render(createElement(AppSidebar, { user: regularUser, projects })));
    const switcher = container.querySelector<HTMLButtonElement>("#project-switcher");
    expect(switcher?.textContent).toContain("Проекты");
    await click(switcher ?? null);
    expect(switcher?.getAttribute("aria-expanded")).toBe("true");
    await click(container.querySelector('a[href="/projects/p1"]'));
    expect(switcher?.getAttribute("aria-expanded")).toBe("false");
  });
});
