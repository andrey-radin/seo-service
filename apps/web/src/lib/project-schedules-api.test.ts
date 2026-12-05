import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; workspaceId: string; role: "user" | "admin" },
  assertProjectAccess: vi.fn(),
  listContentSchedules: vi.fn(),
  createContentSchedule: vi.fn(),
  getContentSchedule: vi.fn(),
  updateContentSchedule: vi.fn(),
  listNeuroPromptSets: vi.fn(),
  listNeuroPrompts: vi.fn(),
  listSemanticPlanningRows: vi.fn(),
}));

vi.mock("./session", () => ({ getCurrentUser: vi.fn(async () => mocks.user) }));
vi.mock("./db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("@seo/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DbModule>();
  return {
    ...actual,
    assertProjectAccess: mocks.assertProjectAccess,
    listContentSchedules: mocks.listContentSchedules,
    createContentSchedule: mocks.createContentSchedule,
    getContentSchedule: mocks.getContentSchedule,
    updateContentSchedule: mocks.updateContentSchedule,
    listNeuroPromptSets: mocks.listNeuroPromptSets,
    listNeuroPrompts: mocks.listNeuroPrompts,
    listSemanticPlanningRows: mocks.listSemanticPlanningRows,
  };
});

import { GET as listSchedules, POST as createSchedule } from "../app/api/projects/[projectId]/schedules/route";
import { PATCH as updateSchedule } from "../app/api/projects/[projectId]/schedules/[scheduleId]/route";

const WORKSPACE = randomUUID();
const PROJECT = randomUUID();
const USER = randomUUID();
const SCHEDULE = randomUUID();
const PROMPT_SET = randomUUID();
const NOW = new Date("2026-11-30T06:30:00.000Z");
const context = () => ({ params: Promise.resolve({ projectId: PROJECT }) });
const scheduleContext = () => ({ params: Promise.resolve({ projectId: PROJECT, scheduleId: SCHEDULE }) });
const request = (body: unknown, method = "POST") => new Request("https://seo.test/api", {
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: SCHEDULE,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    itemId: null,
    kind: "monitoring",
    payload: { schemaVersion: 1, run: { initiatedBy: USER } },
    cron: "30 9 * * 1",
    timezone: "Europe/Moscow",
    status: "active",
    nextRunAt: NOW,
    lastRunAt: null,
    createdBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: USER, workspaceId: WORKSPACE, role: "user" };
  mocks.assertProjectAccess.mockResolvedValue({
    id: PROJECT,
    domain: "example.test",
    settings: { region: ["213"], deviceDefault: "desktop" },
  });
  mocks.listContentSchedules.mockResolvedValue([row()]);
  mocks.createContentSchedule.mockResolvedValue(row());
  mocks.getContentSchedule.mockResolvedValue(row());
  mocks.updateContentSchedule.mockResolvedValue(row({ status: "paused" }));
  mocks.listNeuroPromptSets.mockResolvedValue([{ id: PROMPT_SET, projectId: PROJECT, name: "Промпты" }]);
  mocks.listNeuroPrompts.mockResolvedValue([{ id: randomUUID() }, { id: randomUUID() }]);
  mocks.listSemanticPlanningRows.mockResolvedValue([{ phrase: "one" }, { phrase: "two" }]);
});

describe("project operational schedule API", () => {
  it("lists only monitoring schedules as payload-free DTOs", async () => {
    const response = await listSchedules(new Request("https://seo.test"), context());
    const body = await response.json() as { schedules: Array<Record<string, unknown>> };
    expect(response.status).toBe(200);
    expect(mocks.listContentSchedules).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, { projectId: PROJECT, includeDisabled: true, kinds: ["monitoring", "neuro_monitoring", "digest_weekly"], limit: 100 });
    expect(body.schedules[0]).toMatchObject({ id: SCHEDULE, kind: "monitoring", cron: "30 9 * * 1" });
    expect(body.schedules[0]).not.toHaveProperty("payload");
  });

  it("freezes a monitoring pipeline with server-counted keywords and simple frequency fields", async () => {
    const response = await createSchedule(request({
      templateId: "monitoring",
      input: { periodDays: 28, region: "213", device: "desktop" },
      frequency: "weekly",
      time: "09:30",
    }), context());
    const body = await response.json() as { schedule?: Record<string, unknown> };
    expect(response.status).toBe(201);
    expect(mocks.createContentSchedule).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, expect.objectContaining({
      projectId: PROJECT,
      itemId: null,
      kind: "monitoring",
      cron: "30 9 * * 1",
      timezone: "Europe/Moscow",
      status: "active",
      payload: expect.objectContaining({
        schemaVersion: 1,
        run: expect.objectContaining({
          kind: "pipeline",
          toolId: "pipeline:monitoring",
          projectId: PROJECT,
          initiatedBy: USER,
          manifest: expect.objectContaining({
            pipelinePlan: expect.objectContaining({
              templateId: "monitoring",
              input: expect.objectContaining({ projectId: PROJECT, schedule: "weekly", keywordCount: 2 }),
            }),
          }),
        }),
      }),
    }));
    expect(body.schedule).toMatchObject({ id: SCHEDULE, kind: "monitoring" });
    expect(body.schedule).not.toHaveProperty("payload");
  });

  it("uses the selected project prompt set and its real size for neuro schedules", async () => {
    mocks.createContentSchedule.mockResolvedValue(row({ kind: "neuro_monitoring" }));
    const response = await createSchedule(request({
      templateId: "neuro_monitoring",
      input: { promptSetId: PROMPT_SET, engines: ["yandex"], region: "213" },
      frequency: "daily",
      time: "10:00",
      status: "paused",
    }), context());
    expect(response.status).toBe(201);
    expect(mocks.createContentSchedule).toHaveBeenCalledWith({}, expect.anything(), expect.objectContaining({
      kind: "neuro_monitoring",
      itemId: null,
      cron: "0 10 * * *",
      status: "paused",
      payload: expect.objectContaining({
        run: expect.objectContaining({
          toolId: "pipeline:neuro_monitoring",
          manifest: expect.objectContaining({
            pipelinePlan: expect.objectContaining({
              input: expect.objectContaining({ promptSetId: PROMPT_SET, promptCount: 2, schedule: "daily" }),
            }),
          }),
        }),
      }),
    }));
  });

  it("changes status through the shared schedule repository", async () => {
    const response = await updateSchedule(request({ status: "paused" }, "PATCH"), scheduleContext());
    expect(response.status).toBe(200);
    expect(mocks.updateContentSchedule).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, SCHEDULE, { status: "paused" });
  });
});
