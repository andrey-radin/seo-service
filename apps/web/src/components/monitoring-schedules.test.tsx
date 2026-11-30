// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MonitoringSchedules from "./monitoring-schedules";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router.refresh.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const schedule = {
  id: "11111111-1111-4111-8111-111111111111",
  projectId: "22222222-2222-4222-8222-222222222222",
  itemId: null,
  kind: "monitoring" as never,
  cron: "30 9 * * 1",
  timezone: "Europe/Moscow",
  status: "active" as const,
  nextRunAt: "2026-11-30T06:30:00.000Z",
  lastRunAt: null,
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
};

async function changeSelect(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("MonitoringSchedules", () => {
  it("creates a neuro schedule with the selected prompt set and engines", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ schedule: { ...schedule, kind: "neuro_monitoring" } }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(createElement(MonitoringSchedules, {
      projectId: schedule.projectId,
      initialSchedules: [],
      promptSets: [{ id: "33333333-3333-4333-8333-333333333333", name: "Бренд", promptCount: 2 }],
      defaultRegion: "213",
      defaultDevice: "desktop",
      keywordCount: 5,
    })));
    const selects = container.querySelectorAll("select");
    await changeSelect(selects[0]!, "neuro_monitoring");
    const promptSelect = Array.from(container.querySelectorAll("select"))
      .find((select) => select.querySelector('option[value="33333333-3333-4333-8333-333333333333"]'));
    if (!promptSelect) throw new Error("Missing prompt set select");
    await changeSelect(promptSelect, "33333333-3333-4333-8333-333333333333");
    const engine = container.querySelector<HTMLInputElement>('input[value="chatgpt"]');
    if (!engine) throw new Error("Missing ChatGPT engine");
    await act(async () => engine.click());
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!submit) throw new Error("Missing submit button");
    await act(async () => submit.click());
    expect(fetchMock).toHaveBeenCalledWith(`/api/projects/${schedule.projectId}/schedules`, expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        templateId: "neuro_monitoring",
        input: { promptSetId: "33333333-3333-4333-8333-333333333333", engines: ["chatgpt"], region: "213" },
        frequency: "weekly",
        time: "09:30",
        timezone: "Europe/Moscow",
        status: "active",
      }),
    }));
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(container.querySelector("tbody")?.textContent).toContain("Нейро-видимость");
  });

  it("pauses an active schedule through the shared endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ schedule: { ...schedule, status: "paused" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(createElement(MonitoringSchedules, {
      projectId: schedule.projectId,
      initialSchedules: [schedule],
      promptSets: [],
      defaultRegion: "213",
      defaultDevice: "desktop",
      keywordCount: 0,
    })));
    const pause = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Пауза");
    if (!pause) throw new Error("Missing pause button");
    await act(async () => pause.click());
    expect(fetchMock).toHaveBeenCalledWith(`/api/projects/${schedule.projectId}/schedules/${schedule.id}`, expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ status: "paused" }),
    }));
    expect(container.textContent).toContain("приостановлено");
  });
});
