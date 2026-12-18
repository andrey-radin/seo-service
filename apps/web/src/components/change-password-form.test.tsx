// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChangePasswordForm from "./change-password-form";

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ status: true }) }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function setField(name: string, value: string) {
  const element = container.querySelector<HTMLInputElement>(`[name="${name}"]`);
  if (!element) throw new Error(`Missing field: ${name}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error(`Missing value setter for ${name}`);
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submit() {
  const button = Array.from(container.querySelectorAll("button")).find(
    (entry) => entry.getAttribute("type") === "submit",
  );
  if (!button) throw new Error("Missing submit button");
  await act(async () => button.click());
}

async function render(): Promise<void> {
  await act(async () => root.render(createElement(ChangePasswordForm)));
}

describe("ChangePasswordForm", () => {
  it("меняет пароль и отправляет оба пароля в better-auth", async () => {
    await render();
    await act(async () => {
      setField("current-password", "old-password-123");
      setField("new-password", "new-password-456");
      setField("confirm-password", "new-password-456");
    });
    await submit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/auth/change-password");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      currentPassword: "old-password-123",
      newPassword: "new-password-456",
      revokeOtherSessions: true,
    });
    expect(container.textContent).toContain("Пароль изменён");
  });

  it("не отправляет форму, если пароли не совпадают", async () => {
    await render();
    await act(async () => {
      setField("current-password", "old-password-123");
      setField("new-password", "new-password-456");
      setField("confirm-password", "other-password-789");
    });
    await submit();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("не совпадают");
  });

  it("показывает ошибку при неверном текущем пароле", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ code: "INVALID_PASSWORD", message: "Invalid password" }),
    });
    await render();
    await act(async () => {
      setField("current-password", "wrong-password-123");
      setField("new-password", "new-password-456");
      setField("confirm-password", "new-password-456");
    });
    await submit();

    expect(container.textContent).toContain("Неверный текущий пароль");
  });
});
