import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  listAdminUsers: vi.fn(),
  emitNotification: vi.fn(),
}));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  listAdminUsers: mocks.listAdminUsers,
  emitNotification: mocks.emitNotification,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withSystem: async <T>(operation: () => Promise<T>) => operation(),
  withWorkspace: async <T>(_workspaceId: string, operation: () => Promise<T>) => operation(),
}));
vi.mock("@/lib/server-env", () => ({
  serverEnv: () => ({ INTERNAL_WEBHOOK_SECRET: "test-secret" }),
}));

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listAdminUsers.mockResolvedValue([{ id: "admin-1", workspaceId: "workspace-1" }]);
  mocks.emitNotification.mockResolvedValue({ id: "notification-1" });
});

function request(secret = "test-secret", body: unknown = { kind: "backup_failed", severity: "critical", message: "Backup failed" }): Request {
  return new Request("https://seo.test/api/internal/alerts", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Secret": secret },
    body: JSON.stringify(body),
  });
}

describe("internal alerts", () => {
  it("creates admin notifications for an authenticated webhook", async () => {
    const response = await POST(request());
    expect(response.status).toBe(202);
    expect(mocks.emitNotification).toHaveBeenCalledWith({}, expect.objectContaining({
      userId: "admin-1", kind: "backup_failed", severity: "critical", titleRu: "backup_failed",
    }));
  });

  it("rejects a wrong shared secret", async () => {
    const response = await POST(request("wrong"));
    expect(response.status).toBe(401);
    expect(mocks.listAdminUsers).not.toHaveBeenCalled();
  });
});
