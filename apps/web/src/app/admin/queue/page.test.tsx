import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  listAdminJobs: vi.fn(),
  events: [] as string[],
  scope: null as string | null,
}));

vi.mock("@/lib/session", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@seo/db", () => ({ listAdminJobs: mocks.listAdminJobs }));
vi.mock("@/components/queue-admin-panel", () => ({ QueueAdminPanel: () => null }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async <T,>(workspaceId: string, operation: () => Promise<T>) => {
    const previous = mocks.scope;
    mocks.scope = `workspace:${workspaceId}`;
    mocks.events.push(`scope:start:${mocks.scope}`);
    try {
      return await operation();
    } finally {
      mocks.events.push(`scope:end:${mocks.scope}`);
      mocks.scope = previous;
    }
  },
  withSystem: async <T,>(operation: () => Promise<T>) => {
    const previous = mocks.scope;
    mocks.scope = "system";
    mocks.events.push("scope:start:system");
    try {
      return await operation();
    } finally {
      mocks.events.push("scope:end:system");
      mocks.scope = previous;
    }
  },
}));

import AdminQueuePage from "./page";

const ADMIN = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  email: "admin@example.test",
  name: "Admin",
  role: "admin" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.length = 0;
  mocks.scope = null;
  mocks.requireAdmin.mockResolvedValue(ADMIN);
  mocks.listAdminJobs.mockResolvedValue({ jobs: [], archive: [] });
});

describe("admin queue page tenant isolation", () => {
  it("loads the initial list in the administrator workspace", async () => {
    const createdAt = new Date("2026-11-27T10:00:00.000Z");
    const updatedAt = new Date("2026-11-27T10:01:00.000Z");
    const archivedAt = new Date("2026-11-27T10:02:00.000Z");
    mocks.listAdminJobs.mockImplementation(async () => {
      mocks.events.push(`list:${mocks.scope}`);
      return {
        jobs: [{
          id: "33333333-3333-4333-8333-333333333333",
          runId: "44444444-4444-4444-8444-444444444444",
          kind: "checks",
          status: "queued",
          lane: "service",
          method: null,
          attempts: 0,
          maxAttempts: 3,
          lastError: null,
          createdAt,
          updatedAt,
        }],
        archive: [{
          id: "55555555-5555-4555-8555-555555555555",
          status: "failed",
          archivedReason: "retention",
          archivedAt,
        }],
      };
    });

    const view = await AdminQueuePage();

    expect(mocks.listAdminJobs).toHaveBeenCalledWith({}, { workspaceId: ADMIN.workspaceId });
    expect(mocks.events).toEqual([
      `scope:start:workspace:${ADMIN.workspaceId}`,
      `list:workspace:${ADMIN.workspaceId}`,
      `scope:end:workspace:${ADMIN.workspaceId}`,
    ]);
    expect(view).toMatchObject({
      props: {
        initialJobs: [{
          id: "33333333-3333-4333-8333-333333333333",
          createdAt: createdAt.toISOString(),
          updatedAt: updatedAt.toISOString(),
        }],
        initialArchive: [{
          id: "55555555-5555-4555-8555-555555555555",
          archivedAt: archivedAt.toISOString(),
        }],
      },
    });
  });
});
