import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  listWorkerHeartbeats: vi.fn(),
  appliedMigrations: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDatabase: () => ({ pool: { query: mocks.query } }),
  getDb: () => ({}),
  withSystem: async <T>(operation: () => Promise<T>) => operation(),
}));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  listWorkerHeartbeats: mocks.listWorkerHeartbeats,
  appliedMigrations: mocks.appliedMigrations,
}));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.listWorkerHeartbeats.mockResolvedValue([{
    workerId: "worker-1",
    lane: "service",
    version: "test",
    startedAt: new Date("2026-11-27T10:00:00Z"),
    lastSeenAt: new Date("2026-11-27T10:00:00Z"),
    meta: {},
    stale: false,
  }]);
  // 0115 intentionally revokes runtime SELECT on the migration journal.
  mocks.appliedMigrations.mockRejectedValue(new Error("permission denied for table schema_migrations"));
});

describe("readiness under runtime role hardening", () => {
  it("does not require runtime access to the deployment-only migration journal", async () => {
    const response = await GET();
    const body = await response.json() as { status: string; problems: string[]; migrations: unknown };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "ok", problems: [], migrations: null });
    expect(mocks.appliedMigrations).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledWith("SELECT 1");
  });
});
