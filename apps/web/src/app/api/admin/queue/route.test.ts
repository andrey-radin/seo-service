import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  createDb: vi.fn(),
  getCurrentUser: vi.fn(),
  getJobRunIdForBroker: vi.fn(),
  getRunWorkspaceIdForBroker: vi.fn(),
  listAdminJobs: vi.fn(),
  retryDeadJob: vi.fn(),
  discardJob: vi.fn(),
  writeAuditLog: vi.fn(),
  events: [] as string[],
  scope: null as string | null,
}));

vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/client-ip", () => ({ clientIpFromHeader: () => "127.0.0.1" }));
vi.mock("@/lib/server-env", () => ({
  serverEnv: () => ({ DATABASE_URL: "postgres://test" }),
}));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  createDb: mocks.createDb,
  getJobRunIdForBroker: mocks.getJobRunIdForBroker,
  getRunWorkspaceIdForBroker: mocks.getRunWorkspaceIdForBroker,
  listAdminJobs: mocks.listAdminJobs,
  retryDeadJob: mocks.retryDeadJob,
  discardJob: mocks.discardJob,
  writeAuditLog: mocks.writeAuditLog,
}));

import { GET, POST } from "./route";

const ADMIN = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  role: "admin",
};
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_WORKSPACE_ID = "55555555-5555-4555-8555-555555555555";

function request(action: "retry" | "discard"): Request {
  return new Request("http://localhost/api/admin/queue", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, jobId: JOB_ID }),
  });
}

function databaseDouble() {
  async function scoped<T>(scope: string, operation: () => Promise<T>): Promise<T> {
    const previous = mocks.scope;
    mocks.scope = scope;
    mocks.events.push(`scope:start:${scope}`);
    try {
      return await operation();
    } finally {
      mocks.events.push(`scope:end:${scope}`);
      mocks.scope = previous;
    }
  }

  return {
    db: {},
    withSystem: <T>(operation: () => Promise<T>) => scoped("system", operation),
    withWorkspace: <T>(workspaceId: string, operation: () => Promise<T>) =>
      scoped(`workspace:${workspaceId}`, operation),
    withWorkspaceTransaction: async <T>(workspaceId: string, operation: () => Promise<T>) => {
      const previous = mocks.scope;
      const scope = `workspace:${workspaceId}`;
      mocks.scope = scope;
      mocks.events.push(`transaction:start:${scope}`);
      try {
        const result = await operation();
        mocks.events.push(`transaction:commit:${scope}`);
        return result;
      } catch (error) {
        mocks.events.push(`transaction:rollback:${scope}`);
        throw error;
      } finally {
        mocks.scope = previous;
      }
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as unknown as { __seoDb?: unknown }).__seoDb = undefined;
  mocks.createDb.mockReturnValue(databaseDouble());
  mocks.events.length = 0;
  mocks.scope = null;
  mocks.getCurrentUser.mockResolvedValue(ADMIN);
  mocks.getJobRunIdForBroker.mockImplementation(async () => {
    mocks.events.push(`job-run:${mocks.scope}`);
    return RUN_ID;
  });
  mocks.getRunWorkspaceIdForBroker.mockImplementation(async () => {
    mocks.events.push(`run-workspace:${mocks.scope}`);
    return ADMIN.workspaceId;
  });
  mocks.listAdminJobs.mockResolvedValue({ jobs: [], archive: [] });
  mocks.retryDeadJob.mockImplementation(async () => { mocks.events.push(`retry:${mocks.scope}`); return true; });
  mocks.discardJob.mockImplementation(async () => { mocks.events.push(`discard:${mocks.scope}`); return true; });
  mocks.writeAuditLog.mockImplementation(async () => { mocks.events.push(`audit:${mocks.scope}`); });
});

describe("admin queue tenant boundary", () => {
  it("lists both active jobs and archive only inside the administrator workspace", async () => {
    const createdAt = new Date("2026-11-27T10:00:00.000Z");
    const updatedAt = new Date("2026-11-27T10:01:00.000Z");
    const archivedAt = new Date("2026-11-27T10:02:00.000Z");
    mocks.listAdminJobs.mockImplementation(async () => {
      mocks.events.push(`list:${mocks.scope}`);
      return {
        jobs: [{
          id: JOB_ID,
          runId: RUN_ID,
          kind: "audit",
          status: "dead",
          lane: "service",
          method: null,
          attempts: 3,
          maxAttempts: 3,
          lastError: "timeout",
          createdAt,
          updatedAt,
        }],
        archive: [{ id: JOB_ID, status: "failed", archivedReason: "retention", archivedAt }],
      };
    });

    const response = await GET(new Request("http://localhost/api/admin/queue?status=dead"));

    expect(response.status).toBe(200);
    expect(mocks.listAdminJobs).toHaveBeenCalledWith({}, {
      workspaceId: ADMIN.workspaceId,
      status: "dead",
    });
    expect(mocks.events).toEqual([
      `scope:start:workspace:${ADMIN.workspaceId}`,
      `list:workspace:${ADMIN.workspaceId}`,
      `scope:end:workspace:${ADMIN.workspaceId}`,
    ]);
    expect(await response.json()).toEqual({
      jobs: [{
        id: JOB_ID,
        runId: RUN_ID,
        kind: "audit",
        status: "dead",
        lane: "service",
        method: null,
        attempts: 3,
        maxAttempts: 3,
        lastError: "timeout",
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
      }],
      archive: [{
        id: JOB_ID,
        status: "failed",
        archivedReason: "retention",
        archivedAt: archivedAt.toISOString(),
      }],
    });
  });

  it("rejects a cross-workspace job before mutation or audit", async () => {
    mocks.getRunWorkspaceIdForBroker.mockImplementation(async () => {
      mocks.events.push(`run-workspace:${mocks.scope}`);
      return OTHER_WORKSPACE_ID;
    });

    const response = await POST(request("retry"));

    expect(response.status).toBe(403);
    expect(mocks.retryDeadJob).not.toHaveBeenCalled();
    expect(mocks.discardJob).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.events).toEqual([
      "scope:start:system",
      "job-run:system",
      "run-workspace:system",
      "scope:end:system",
    ]);
  });

  it.each(["retry", "discard"] as const)("resolves the owner through the broker then performs %s and audit in one tenant transaction", async (action) => {
    let releaseMutation!: (value: boolean) => void;
    const mutationResult = new Promise<boolean>((resolve) => { releaseMutation = resolve; });
    const mutation = action === "retry" ? mocks.retryDeadJob : mocks.discardJob;
    mutation.mockImplementationOnce(async () => {
      mocks.events.push(`${action}:workspace:${ADMIN.workspaceId}`);
      return mutationResult;
    });

    const responsePromise = POST(request(action));
    try {
      await vi.waitFor(() => {
        expect(mocks.events).toContain(`${action}:workspace:${ADMIN.workspaceId}`);
      });
      expect(mocks.writeAuditLog).not.toHaveBeenCalled();
      expect(mocks.events).not.toContain(`transaction:commit:workspace:${ADMIN.workspaceId}`);
    } finally {
      releaseMutation(true);
    }
    const response = await responsePromise;

    expect(response.status).toBe(200);
    expect(mocks.getJobRunIdForBroker).toHaveBeenCalledWith({}, JOB_ID);
    expect(mocks.getRunWorkspaceIdForBroker).toHaveBeenCalledWith({}, RUN_ID);
    expect(action === "retry" ? mocks.retryDeadJob : mocks.discardJob).toHaveBeenCalledOnce();
    expect(mocks.events).toEqual([
      "scope:start:system",
      "job-run:system",
      "run-workspace:system",
      "scope:end:system",
      `transaction:start:workspace:${ADMIN.workspaceId}`,
      `${action}:workspace:${ADMIN.workspaceId}`,
      `audit:workspace:${ADMIN.workspaceId}`,
      `transaction:commit:workspace:${ADMIN.workspaceId}`,
    ]);
  });

  it.each(["retry", "discard"] as const)("rolls back %s when its audit cannot be written", async (action) => {
    mocks.writeAuditLog.mockImplementationOnce(async () => {
      mocks.events.push(`audit:workspace:${ADMIN.workspaceId}`);
      throw new Error("audit unavailable: postgres://user:supersecret@db.example/app");
    });

    const response = await POST(request(action));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal" });
    expect(mocks.events).toEqual([
      "scope:start:system",
      "job-run:system",
      "run-workspace:system",
      "scope:end:system",
      `transaction:start:workspace:${ADMIN.workspaceId}`,
      `${action}:workspace:${ADMIN.workspaceId}`,
      `audit:workspace:${ADMIN.workspaceId}`,
      `transaction:rollback:workspace:${ADMIN.workspaceId}`,
    ]);
  });

  it("returns a conflict for a missing job without entering a tenant scope", async () => {
    mocks.getJobRunIdForBroker.mockImplementation(async () => {
      mocks.events.push(`job-run:${mocks.scope}`);
      return null;
    });

    const response = await POST(request("discard"));

    expect(response.status).toBe(409);
    expect(mocks.getRunWorkspaceIdForBroker).not.toHaveBeenCalled();
    expect(mocks.discardJob).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.events).toEqual(["scope:start:system", "job-run:system", "scope:end:system"]);
  });
});
