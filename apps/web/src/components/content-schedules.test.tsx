// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentScheduleView } from "../lib/content-view";
import type * as ContentSchedulesViewModule from "../lib/content-schedules-view";
import { ContentSchedules } from "./content-schedules";

const mocks = vi.hoisted(() => ({ submitContentSchedule: vi.fn() }));

vi.mock("../lib/content-schedules-view", async (importOriginal) => {
  const actual = await importOriginal<typeof ContentSchedulesViewModule>();
  mocks.submitContentSchedule.mockImplementation(actual.submitContentSchedule);
  return { ...actual, submitContentSchedule: mocks.submitContentSchedule };
});
vi.mock("next/navigation", () => ({ useRouter: vi.fn(() => ({ refresh: vi.fn() })) }));

const PROJECT = "44444444-4444-4444-8444-444444444444";
const ITEM = "77777777-7777-4777-8777-777777777777";
const VERSION = "88888888-8888-4888-8888-888888888888";
const item = {
  id: ITEM,
  projectId: PROJECT,
  slug: "statya",
  title: null,
  geoScore: null,
  primaryUrl: null,
  language: "ru",
  status: "published",
  revision: 1,
  draftVersionId: null,
  liveVersionId: VERSION,
  updatedAt: "2026-11-27T10:00:00.000Z",
};
const created: ContentScheduleView = {
  id: "66666666-6666-4666-8666-666666666666",
  projectId: PROJECT,
  itemId: null,
  kind: "content_produce",
  cron: "0 9 * * *",
  timezone: "Europe/Moscow",
  status: "active",
  nextRunAt: "2026-11-28T06:00:00.000Z",
  lastRunAt: null,
  createdAt: "2026-11-27T10:00:00.000Z",
  updatedAt: "2026-11-27T10:00:00.000Z",
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function setField(name: string, value: string) {
  const element = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
  if (!element) throw new Error(`Missing form field: ${name}`);
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error(`Missing value setter for ${name}`);
  setter.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

describe("content schedule form wiring", () => {
  it("offers refresh by default and never submits recurring production of a new slug", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ schedule: created }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<ContentSchedules projectId={PROJECT} initialSchedules={[]} items={[item]} targets={[]} />);
    });
    expect(container.querySelector('option[value="content_produce"]')).toBeNull();
    expect(container.querySelector<HTMLSelectElement>('[name="toolId"]')?.value).toBe("content_refresh");
    await act(async () => {
      setField("brand", "Пример");
      setField("topic", "Тема статьи");
      setField("slug", "statya");
      setField("contentId", ITEM);
      setField("refreshFromVersionId", VERSION);
      setField("refreshReason", "Устаревшие данные");
      setField("cron", "0 9 * * *");
    });
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!submit) throw new Error("Missing schedule submit button");
    await act(async () => submit.click());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`/api/projects/${PROJECT}/content/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: expect.any(String),
    });
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(options.body))).toEqual({
      toolId: "content_refresh",
      input: {
        brand: "Пример",
        topic: "Тема статьи",
        slug: "statya",
        contentId: ITEM,
        refreshFromVersionId: VERSION,
        refreshReason: "Устаревшие данные",
      },
      cron: "0 9 * * *",
      timezone: "Europe/Moscow",
      status: "active",
    });
    expect(mocks.submitContentSchedule).toHaveBeenCalledTimes(1);
    expect(mocks.submitContentSchedule).toHaveBeenCalledWith({
      projectId: PROJECT,
      form: expect.objectContaining({
        toolId: "content_refresh",
        brand: "Пример",
        topic: "Тема статьи",
        slug: "statya",
        contentId: ITEM,
        refreshFromVersionId: VERSION,
        refreshReason: "Устаревшие данные",
        cron: "0 9 * * *",
        timezone: "Europe/Moscow",
        status: "active",
      }),
    });
    expect(container.textContent).toContain(created.id);
  });
});
