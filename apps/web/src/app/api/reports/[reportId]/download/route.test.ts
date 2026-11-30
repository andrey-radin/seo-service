import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getReportWithProject: vi.fn(),
  assertProjectAccess: vi.fn(),
}));

vi.mock("@seo/db", () => ({
  NotFoundError: class NotFoundError extends Error {},
  getReportWithProject: mocks.getReportWithProject,
  assertProjectAccess: mocks.assertProjectAccess,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, callback: (db: unknown) => Promise<unknown>) => callback({}),
}));
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => ({ id: "u1", workspaceId: "w1", role: "admin" }),
}));

import { GET } from "./route";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seo-report-"));
  file = path.join(dir, "audit.xlsx");
  writeFileSync(file, "report-content");
  mocks.getReportWithProject.mockReset();
  mocks.assertProjectAccess.mockReset();
  mocks.assertProjectAccess.mockResolvedValue({ id: "p1" });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("report download", () => {
  it("allows a worker report that belongs to a run and accessible project", async () => {
    mocks.getReportWithProject.mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "22222222-2222-4222-8222-222222222222",
      runId: "33333333-3333-4333-8333-333333333333",
      path: file,
      format: "xlsx",
    });
    const response = await GET(new Request("http://localhost/api/reports/11111111-1111-4111-8111-111111111111/download"), {
      params: Promise.resolve({ reportId: "11111111-1111-4111-8111-111111111111" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("spreadsheetml");
    expect(await response.text()).toBe("report-content");
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(
      expect.anything(),
      { userId: "u1", workspaceId: "w1", role: "admin" },
      "22222222-2222-4222-8222-222222222222",
    );
  });
});
