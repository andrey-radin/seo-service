// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ScenariosPage from "./page";

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u" }) }));
vi.mock("@/components/app-shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

it("ссылка сценария и его справка доступны по отдельности", async () => {
  document.body.innerHTML = renderToStaticMarkup(await ScenariosPage());
  const link = document.querySelector('a[href="/scenarios/quick_audit"]');
  expect(link?.textContent).toContain("Быстрый аудит");
  expect(document.querySelector('button[aria-label="Справка: Быстрый аудит"]')).not.toBeNull();
  expect(document.querySelectorAll("main button")).toHaveLength(document.querySelectorAll("main a").length);
  expect(document.querySelector("a button")).toBeNull();
});
