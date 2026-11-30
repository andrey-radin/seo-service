import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  updateProjectAction: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async <T>(_workspaceId: string, operation: () => Promise<T>) => operation(),
}));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  updateProjectAction: mocks.updateProjectAction,
}));

import { PATCH } from "./route";

const PROJECT = "22222222-2222-4222-8222-222222222222";
const ACTION = "33333333-3333-4333-8333-333333333333";
const USER = { id: "44444444-4444-4444-8444-444444444444", workspaceId: "11111111-1111-4111-8111-111111111111", role: "admin" };
const NOW = new Date("2026-11-29T10:00:00.000Z");

function request(body: unknown): Request {
  return new Request(`http://localhost/api/projects/${PROJECT}/actions/${ACTION}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentUser.mockResolvedValue(USER);
  mocks.updateProjectAction.mockResolvedValue({
    id: ACTION, projectId: PROJECT, taskKey: "task", sourceKind: "audit", sourceRef: null,
    ruleId: "img_alt_missing", scope: "site", scopeRef: "example.test", titleRu: "Fix alt",
    impact: 7, effort: 3, priority: 72.5, affected: [], status: "in_progress",
    assigneeId: null, dueDate: null, firstSeenRun: null, lastSeenRun: null, resolvedRun: null,
    ignoreReason: null, createdAt: NOW, updatedAt: NOW,
  });
});

describe("PATCH project action", () => {
  it("updates an action in the authenticated workspace", async () => {
    const response = await PATCH(request({ status: "in_progress" }), { params: Promise.resolve({ projectId: PROJECT, actionId: ACTION }) });
    expect(response.status).toBe(200);
    expect(mocks.updateProjectAction).toHaveBeenCalledWith({}, {
      userId: USER.id,
      workspaceId: USER.workspaceId,
      role: USER.role,
    }, PROJECT, ACTION, { status: "in_progress" });
    const body = await response.json() as { action: { status: string } };
    expect(body.action.status).toBe("in_progress");
  });

  it("rejects an ignored action without a reason", async () => {
    const response = await PATCH(request({ status: "ignored" }), { params: Promise.resolve({ projectId: PROJECT, actionId: ACTION }) });
    expect(response.status).toBe(400);
    expect(mocks.updateProjectAction).not.toHaveBeenCalled();
  });
});
