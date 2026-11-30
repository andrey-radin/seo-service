import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";
import type * as ContentApiModule from "./content-api";

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; workspaceId: string; role: "user" | "admin" },
  assertProjectAccess: vi.fn(),
  listContentSchedules: vi.fn(),
  createContentSchedule: vi.fn(),
  getContentSchedule: vi.fn(),
  updateContentSchedule: vi.fn(),
  listKeywordsBySet: vi.fn(),
  assertContentReferences: vi.fn(),
  assertReleaseRecords: vi.fn(),
  getContentItem: vi.fn(),
  getContentVersion: vi.fn(),
  getUsableContentPublicationTarget: vi.fn(),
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
    listKeywordsBySet: mocks.listKeywordsBySet,
    getContentItem: mocks.getContentItem,
    getContentVersion: mocks.getContentVersion,
  };
});
vi.mock("./content-publication-targets", () => ({
  getUsableContentPublicationTarget: mocks.getUsableContentPublicationTarget,
}));
vi.mock("./content-api", async (importOriginal) => {
  const actual = await importOriginal<typeof ContentApiModule>();
  return { ...actual, assertContentReferences: mocks.assertContentReferences, assertReleaseRecords: mocks.assertReleaseRecords };
});

import { GET as listSchedules, POST as createSchedule } from "../app/api/projects/[projectId]/content/schedules/route";
import { PATCH as updateSchedule } from "../app/api/projects/[projectId]/content/schedules/[scheduleId]/route";

const WORKSPACE = randomUUID();
const PROJECT = randomUUID();
const USER = randomUUID();
const SCHEDULE = randomUUID();
const CONTENT = randomUUID();
const SOURCE_VERSION = randomUUID();
const NOW = new Date("2026-11-27T10:00:00.000Z");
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
    kind: "content_produce",
    payload: { schemaVersion: 1, run: { initiatedBy: USER } },
    cron: "0 9 * * *",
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

function refreshInput(overrides: Record<string, unknown> = {}) {
  return {
    brand: "Пример",
    topic: "Тема статьи",
    slug: "statya",
    contentId: CONTENT,
    refreshFromVersionId: SOURCE_VERSION,
    refreshReason: "Устаревшие данные",
    ...overrides,
  };
}

function releasableVersion(id: string, itemId: string) {
  const content = { slug: "statya" };
  return {
    id,
    itemId,
    stage: "fact_checked",
    schemaVersion: "content-article.v1",
    content,
    contentHash: createHash("sha256").update('{"slug":"statya"}').digest("hex"),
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
  mocks.listKeywordsBySet.mockResolvedValue([]);
  mocks.assertContentReferences.mockResolvedValue(undefined);
  mocks.assertReleaseRecords.mockResolvedValue(undefined);
  mocks.getContentItem.mockResolvedValue({ id: CONTENT, projectId: PROJECT, slug: "statya", status: "published", liveVersionId: SOURCE_VERSION });
  mocks.getContentVersion.mockResolvedValue({ id: SOURCE_VERSION, itemId: CONTENT, stage: "published" });
  mocks.getUsableContentPublicationTarget.mockResolvedValue({ id: randomUUID(), projectId: PROJECT, enabled: true });
});

describe("content schedule API", () => {
  it("requires a session before listing or creating schedules", async () => {
    mocks.user = null;
    expect((await listSchedules(new Request("https://seo.test"), context())).status).toBe(401);
    expect((await createSchedule(request({
      toolId: "content_refresh",
      input: { brand: "Пример", topic: "Тема статьи", slug: "statya" },
      cron: "0 9 * * *",
    }), context())).status).toBe(401);
    expect(mocks.listContentSchedules).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects recurring production of new articles because a frozen slug cannot identify later occurrences", async () => {
    const response = await createSchedule(request({
      toolId: "content_produce",
      input: { brand: "Пример", topic: "Тема статьи", slug: "statya" },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(400);
    expect(mocks.assertContentReferences).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects an inaccessible project before schedule repository calls", async () => {
    const { NotFoundError } = await import("@seo/db");
    mocks.assertProjectAccess.mockRejectedValue(new NotFoundError("Project not found"));

    const listed = await listSchedules(new Request("https://seo.test"), context());
    const created = await createSchedule(request({
      toolId: "content_refresh",
      input: { brand: "Пример", topic: "Тема статьи", slug: "statya" },
      cron: "0 9 * * *",
    }), context());
    const updated = await updateSchedule(request({ status: "paused" }, "PATCH"), scheduleContext());

    expect([listed.status, created.status, updated.status]).toEqual([404, 404, 404]);
    expect(mocks.listContentSchedules).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
    expect(mocks.getContentSchedule).not.toHaveBeenCalled();
    expect(mocks.updateContentSchedule).not.toHaveBeenCalled();
  });

  it("lists active, paused and disabled schedules as payload-free DTOs", async () => {
    mocks.listContentSchedules.mockResolvedValue([
      row(),
      row({ id: randomUUID(), status: "paused" }),
      row({ id: randomUUID(), status: "disabled" }),
    ]);
    const response = await listSchedules(new Request("https://seo.test"), context());
    const body = await response.json() as { schedules: Array<Record<string, unknown>> };

    expect(response.status).toBe(200);
    expect(mocks.listContentSchedules).toHaveBeenCalledWith({}, {
      userId: USER,
      workspaceId: WORKSPACE,
      role: "user",
    }, { projectId: PROJECT, includeDisabled: true, kinds: ["content_produce", "content_release"], limit: 100 });
    expect(body.schedules).toHaveLength(3);
    expect(body.schedules[0]).toMatchObject({ id: SCHEDULE, nextRunAt: NOW.toISOString() });
    for (const schedule of body.schedules) {
      expect(schedule).not.toHaveProperty("payload");
      expect(schedule).not.toHaveProperty("createdBy");
      expect(schedule).not.toHaveProperty("workspaceId");
    }
  });

  it("creates a schedule from a server-frozen tool plan and never returns its payload", async () => {
    const response = await createSchedule(request({
      toolId: "content_refresh",
      input: refreshInput({ projectId: randomUUID() }),
      cron: "0 9 * * *",
      timezone: "Europe/Moscow",
    }), context());

    expect(response.status).toBe(201);
    expect(mocks.createContentSchedule).toHaveBeenCalledWith({}, {
      userId: USER,
      workspaceId: WORKSPACE,
      role: "user",
    }, expect.objectContaining({
      projectId: PROJECT,
      kind: "content_produce",
      cron: "0 9 * * *",
      timezone: "Europe/Moscow",
      status: "active",
      payload: {
        schemaVersion: 1,
        run: expect.objectContaining({
          kind: "tool",
          toolId: "content_refresh",
          projectId: PROJECT,
          initiatedBy: USER,
        }),
      },
    }));
    const body = await response.json() as { schedule: Record<string, unknown> };
    expect(body.schedule).toMatchObject({ id: SCHEDULE, kind: "content_produce", status: "active" });
    expect(body.schedule).not.toHaveProperty("payload");
    expect(body.schedule).not.toHaveProperty("createdBy");
    expect(body.schedule).not.toHaveProperty("workspaceId");
  });

  it("resolves the keyword set size before freezing the plan", async () => {
    const keywordSetId = randomUUID();
    mocks.listKeywordsBySet.mockResolvedValue([{ keywordId: randomUUID() }, { keywordId: randomUUID() }]);
    const response = await createSchedule(request({
      toolId: "content_refresh",
      input: refreshInput({ keywordSetId }),
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(201);
    expect(mocks.listKeywordsBySet).toHaveBeenCalledWith({}, keywordSetId, PROJECT);
    const payload = mocks.createContentSchedule.mock.calls[0]?.[2].payload as {
      run: { units: Array<{ payload: { plan: { context: { keywordSetSize?: number } } } }> };
    };
    expect(payload.run.units[0]?.payload.plan.context.keywordSetSize).toBe(2);
  });

  it("checks ownership, primary URL domain and content references before persistence", async () => {
    const baseInput = refreshInput();
    const foreignOwner = await createSchedule(request({
      toolId: "content_refresh",
      input: { ...baseInput, ownerId: randomUUID() },
      cron: "0 9 * * *",
    }), context());
    expect(foreignOwner.status).toBe(403);

    const foreignDomain = await createSchedule(request({
      toolId: "content_refresh",
      input: { ...baseInput, primaryUrl: "https://other.test/statya" },
      cron: "0 9 * * *",
    }), context());
    expect(foreignDomain.status).toBe(400);

    const { NotFoundError } = await import("@seo/db");
    mocks.assertContentReferences.mockRejectedValueOnce(new NotFoundError("Keyword set not found"));
    const missingReference = await createSchedule(request({
      toolId: "content_refresh",
      input: { ...baseInput, keywordSetId: randomUUID() },
      cron: "0 9 * * *",
    }), context());
    expect(missingReference.status).toBe(404);
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();

    const clusterId = randomUUID();
    mocks.assertContentReferences.mockRejectedValueOnce(new NotFoundError("Cluster not found"));
    const missingCluster = await createSchedule(request({
      toolId: "content_refresh",
      input: { ...baseInput, clusterId },
      cron: "0 9 * * *",
    }), context());
    expect(missingCluster.status).toBe(404);
    expect(mocks.assertContentReferences).toHaveBeenLastCalledWith({}, {
      userId: USER,
      workspaceId: WORKSPACE,
      role: "user",
    }, expect.objectContaining({ projectId: PROJECT, clusterId }));
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("checks release item, version and target tenancy before freezing the schedule", async () => {
    const contentId = randomUUID();
    const versionId = randomUUID();
    const targetId = randomUUID();
    const releaseInput = { contentId, versionId, targetId, operation: "publish" };
    mocks.getContentItem.mockResolvedValue({ id: contentId, projectId: PROJECT, slug: "statya", status: "approved", draftVersionId: versionId });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    mocks.getUsableContentPublicationTarget.mockResolvedValue({ id: targetId, projectId: PROJECT, enabled: true });
    const response = await createSchedule(request({
      toolId: "content_release",
      input: releaseInput,
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(201);
    expect(mocks.getContentItem).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, contentId);
    expect(mocks.getContentVersion).toHaveBeenCalledWith({}, contentId, versionId);
    expect(mocks.getUsableContentPublicationTarget).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, PROJECT, targetId);
    expect(mocks.createContentSchedule).toHaveBeenCalledWith({}, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, expect.objectContaining({
      itemId: contentId,
      kind: "content_release",
      payload: expect.objectContaining({
        run: expect.objectContaining({ toolId: "content_release", projectId: PROJECT }),
      }),
    }));
    const persisted = mocks.createContentSchedule.mock.calls[0]?.[2] as {
      payload: {
        run: {
          manifest: { inputParams: Record<string, unknown> };
          units: Array<{ payload: { input: Record<string, unknown>; plan: { input: Record<string, unknown> } } }>;
        };
      };
    };
    const expectedReleaseInput = { ...releaseInput, projectId: PROJECT };
    expect(persisted.payload.run.manifest.inputParams).toEqual(expectedReleaseInput);
    expect(persisted.payload.run.units[0]?.payload.input).toEqual(expectedReleaseInput);
    expect(persisted.payload.run.units[0]?.payload.plan.input).toEqual(expectedReleaseInput);

    mocks.createContentSchedule.mockClear();
    mocks.getContentItem.mockResolvedValue({ id: contentId, projectId: randomUUID(), slug: "statya", status: "approved" });
    const foreign = await createSchedule(request({
      toolId: "content_release",
      input: releaseInput,
      cron: "0 9 * * *",
    }), context());
    expect(foreign.status).toBe(404);
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects a release when its exact version is missing or outside the item", async () => {
    const { NotFoundError } = await import("@seo/db");
    const contentId = randomUUID();
    const versionId = randomUUID();
    const targetId = randomUUID();
    const releaseInput = { contentId, versionId, targetId, operation: "publish" };
    mocks.getContentItem.mockResolvedValue({ id: contentId, projectId: PROJECT, slug: "statya", status: "approved" });
    mocks.getContentVersion.mockRejectedValue(new NotFoundError("Content version not found"));

    const response = await createSchedule(request({
      toolId: "content_release",
      input: releaseInput,
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(404);
    expect(mocks.getUsableContentPublicationTarget).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects a release when its publication target is missing or unusable", async () => {
    const { NotFoundError } = await import("@seo/db");
    const contentId = randomUUID();
    const versionId = randomUUID();
    const targetId = randomUUID();
    const releaseInput = { contentId, versionId, targetId, operation: "publish" };
    mocks.getContentItem.mockResolvedValue({ id: contentId, projectId: PROJECT, slug: "statya", status: "approved", draftVersionId: versionId });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    mocks.getUsableContentPublicationTarget.mockRejectedValue(new NotFoundError("Publication target not found"));

    const response = await createSchedule(request({
      toolId: "content_release",
      input: releaseInput,
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(404);
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it.each([
    ["awaiting review", "review", "current"],
    ["approved but stale", "approved", "stale"],
  ] as const)("rejects a publish schedule for an item that is %s", async (_label, status, draft) => {
    const contentId = randomUUID();
    const versionId = randomUUID();
    mocks.getContentItem.mockResolvedValue({
      id: contentId,
      projectId: PROJECT,
      slug: "statya",
      status,
      draftVersionId: draft === "current" ? versionId : randomUUID(),
    });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    const response = await createSchedule(request({
      toolId: "content_release",
      input: { contentId, versionId, targetId: randomUUID(), operation: "publish" },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(409);
    expect(mocks.assertReleaseRecords).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects a publish schedule without an exact-version approval record", async () => {
    const { ContentConflictError } = await import("@seo/db");
    const contentId = randomUUID();
    const versionId = randomUUID();
    mocks.getContentItem.mockResolvedValue({
      id: contentId, projectId: PROJECT, slug: "statya", status: "approved", draftVersionId: versionId,
    });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    mocks.assertReleaseRecords.mockRejectedValue(new ContentConflictError("Exact content version has no approval record"));
    const response = await createSchedule(request({
      toolId: "content_release",
      input: { contentId, versionId, targetId: randomUUID(), operation: "publish" },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(409);
    expect(mocks.assertReleaseRecords).toHaveBeenCalledWith({}, expect.objectContaining({ workspaceId: WORKSPACE }), {
      itemId: contentId, versionId, targetId: expect.any(String), operation: "publish",
    });
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it.each([
    ["not published", "approved", "different"],
    ["already live", "published", "same"],
  ] as const)("rejects a rollback schedule when the selected version is %s", async (_label, status, live) => {
    const contentId = randomUUID();
    const versionId = randomUUID();
    mocks.getContentItem.mockResolvedValue({
      id: contentId,
      projectId: PROJECT,
      slug: "statya",
      status,
      liveVersionId: live === "same" ? versionId : randomUUID(),
    });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    const response = await createSchedule(request({
      toolId: "content_release",
      input: { contentId, versionId, targetId: randomUUID(), operation: "rollback" },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(409);
    expect(mocks.assertReleaseRecords).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects a rollback schedule without prior live verification on the target", async () => {
    const { ContentConflictError } = await import("@seo/db");
    const contentId = randomUUID();
    const versionId = randomUUID();
    mocks.getContentItem.mockResolvedValue({
      id: contentId, projectId: PROJECT, slug: "statya", status: "published", liveVersionId: randomUUID(),
    });
    mocks.getContentVersion.mockResolvedValue(releasableVersion(versionId, contentId));
    mocks.assertReleaseRecords.mockRejectedValue(new ContentConflictError("Version was not verified on this target"));
    const response = await createSchedule(request({
      toolId: "content_release",
      input: { contentId, versionId, targetId: randomUUID(), operation: "rollback" },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(409);
    expect(mocks.assertReleaseRecords).toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects a refresh schedule unless the item is in a refreshable state", async () => {
    const contentId = randomUUID();
    mocks.getContentItem.mockResolvedValue({ id: contentId, projectId: PROJECT, slug: "statya", status: "review" });
    const response = await createSchedule(request({
      toolId: "content_refresh",
      input: {
        contentId,
        refreshFromVersionId: randomUUID(),
        refreshReason: "Устаревшие данные",
        brand: "Пример",
        topic: "Тема статьи",
        slug: "statya",
      },
      cron: "0 9 * * *",
    }), context());

    expect(response.status).toBe(409);
    expect(mocks.getContentVersion).not.toHaveBeenCalled();
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("rejects unknown body fields before building or persisting a schedule", async () => {
    const response = await createSchedule(request({
      toolId: "content_refresh",
      input: { brand: "Пример", topic: "Тема статьи", slug: "statya" },
      cron: "0 9 * * *",
      workspaceId: randomUUID(),
    }), context());
    expect(response.status).toBe(400);
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("returns validation issues for invalid tool input without persisting", async () => {
    const response = await createSchedule(request({
      toolId: "content_release",
      input: { contentId: randomUUID() },
      cron: "0 9 * * *",
    }), context());
    const body = await response.json() as { error?: string; issues?: string[] };

    expect(response.status).toBe(400);
    expect(body.error).toBe("invalid");
    expect(body.issues?.join(" ")).toContain("versionId");
    expect(mocks.createContentSchedule).not.toHaveBeenCalled();
  });

  it("maps schedule validation and conflict failures without leaking internals", async () => {
    const { ScheduleConflictError, ScheduleValidationError } = await import("@seo/db");
    mocks.createContentSchedule.mockRejectedValueOnce(new ScheduleValidationError("invalid cron"));
    const invalid = await createSchedule(request({
      toolId: "content_refresh",
      input: refreshInput(),
      cron: "invalid",
    }), context());
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid cron" });

    mocks.createContentSchedule.mockRejectedValueOnce(new ScheduleConflictError("schedule changed"));
    const conflict = await createSchedule(request({
      toolId: "content_refresh",
      input: refreshInput(),
      cron: "0 9 * * *",
    }), context());
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "schedule changed" });
  });

  it("requires a session before changing schedule status", async () => {
    mocks.user = null;
    const response = await updateSchedule(request({ status: "paused" }, "PATCH"), scheduleContext());
    expect(response.status).toBe(401);
    expect(mocks.getContentSchedule).not.toHaveBeenCalled();
    expect(mocks.updateContentSchedule).not.toHaveBeenCalled();
  });

  it.each(["paused", "active", "disabled"] as const)(
    "checks the schedule inside the requested project before setting status to %s",
    async (status) => {
      mocks.updateContentSchedule.mockResolvedValue(row({ status }));
      const response = await updateSchedule(request({ status }, "PATCH"), scheduleContext());
      expect(response.status).toBe(200);
      expect(mocks.getContentSchedule).toHaveBeenCalledWith({}, {
        userId: USER,
        workspaceId: WORKSPACE,
        role: "user",
      }, SCHEDULE, PROJECT);
      expect(mocks.updateContentSchedule).toHaveBeenCalledWith({}, {
        userId: USER,
        workspaceId: WORKSPACE,
        role: "user",
      }, SCHEDULE, { status });
      const body = await response.json() as { schedule: Record<string, unknown> };
      expect(body.schedule).toMatchObject({ id: SCHEDULE, status });
      expect(body.schedule).not.toHaveProperty("payload");
      expect(body.schedule).not.toHaveProperty("createdBy");
      expect(body.schedule).not.toHaveProperty("workspaceId");
    },
  );

  it("maps PATCH validation and conflict failures and rejects unknown fields", async () => {
    const { ScheduleConflictError, ScheduleValidationError } = await import("@seo/db");
    mocks.updateContentSchedule.mockRejectedValueOnce(new ScheduleValidationError("invalid cron"));
    const invalid = await updateSchedule(request({ status: "paused" }, "PATCH"), scheduleContext());
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid cron" });

    mocks.updateContentSchedule.mockRejectedValueOnce(new ScheduleConflictError("schedule changed"));
    const conflict = await updateSchedule(request({ status: "paused" }, "PATCH"), scheduleContext());
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "schedule changed" });

    mocks.updateContentSchedule.mockClear();
    const unknown = await updateSchedule(request({ status: "paused", payload: {} }, "PATCH"), scheduleContext());
    expect(unknown.status).toBe(400);
    expect(mocks.updateContentSchedule).not.toHaveBeenCalled();
  });

  it("returns 404 without updating when the schedule is outside the project", async () => {
    const { NotFoundError } = await import("@seo/db");
    mocks.getContentSchedule.mockRejectedValue(new NotFoundError());
    const response = await updateSchedule(request({ status: "disabled" }, "PATCH"), scheduleContext());
    expect(response.status).toBe(404);
    expect(mocks.updateContentSchedule).not.toHaveBeenCalled();
  });
});
