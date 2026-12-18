import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getReportWithProject: vi.fn(),
  assertProjectAccess: vi.fn(),
  createReportShareLink: vi.fn(),
  listReportShareLinks: vi.fn(),
  revokeReportShareLink: vi.fn(),
  writeAuditLog: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@seo/db", () => ({
  NotFoundError: class NotFoundError extends Error {},
  getReportWithProject: mocks.getReportWithProject,
  assertProjectAccess: mocks.assertProjectAccess,
  createReportShareLink: mocks.createReportShareLink,
  listReportShareLinks: mocks.listReportShareLinks,
  revokeReportShareLink: mocks.revokeReportShareLink,
  writeAuditLog: mocks.writeAuditLog,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, callback: (db: unknown) => Promise<unknown>) => callback({}),
}));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/client-ip", () => ({ clientIpFromHeader: () => "127.0.0.1" }));

import { DELETE, GET, POST } from "./route";

const REPORT = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const LINK = "44444444-4444-4444-8444-444444444444";

function report(overrides: Record<string, unknown> = {}) {
  return { id: REPORT, projectId: PROJECT, runId: "run-1", path: "C:/reports/r.docx", format: "docx", ...overrides };
}

function link(overrides: Record<string, unknown> = {}) {
  return {
    id: LINK,
    reportId: REPORT,
    expiresAt: "2027-01-01T00:00:00.000Z",
    revokedAt: null,
    allowDownload: true,
    viewCount: 0,
    lastViewAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("report share API", () => {
  it("требует авторизацию", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/reports/x/share"), {
      params: Promise.resolve({ reportId: REPORT }),
    });
    expect(response.status).toBe(401);
  });

  it("создаёт ссылку и пишет аудит без токена", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: USER, workspaceId: "w1", role: "admin" });
    mocks.getReportWithProject.mockResolvedValue(report());
    mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
    mocks.createReportShareLink.mockResolvedValue({ token: "shr_secret", link: link() });
    mocks.writeAuditLog.mockResolvedValue(undefined);

    const response = await POST(
      new Request("http://localhost/api/reports/" + REPORT + "/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresInDays: 7 }),
      }),
      { params: Promise.resolve({ reportId: REPORT }) },
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { token: string; path: string };
    expect(body.token).toBe("shr_secret");
    expect(body.path).toBe("/api/share/shr_secret");
    expect(mocks.createReportShareLink).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: "w1",
      reportId: REPORT,
      createdBy: USER,
      allowDownload: true,
    }));
    const audit = mocks.writeAuditLog.mock.calls[0]?.[1] as { action: string; meta: Record<string, unknown> };
    expect(audit.action).toBe("share_link.create");
    expect(JSON.stringify(audit)).not.toContain("shr_secret");
  });

  it("не создаёт ссылку на отчёт без файла", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: USER, workspaceId: "w1", role: "user" });
    mocks.getReportWithProject.mockResolvedValue(report({ path: null }));
    const response = await POST(
      new Request("http://localhost/api/reports/" + REPORT + "/share", {
        method: "POST",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ reportId: REPORT }) },
    );
    expect(response.status).toBe(404);
    expect(mocks.createReportShareLink).not.toHaveBeenCalled();
  });

  it("возвращает список и отзывает ссылку", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: USER, workspaceId: "w1", role: "admin" });
    mocks.getReportWithProject.mockResolvedValue(report());
    mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
    mocks.listReportShareLinks.mockResolvedValue([link()]);

    const list = await GET(new Request("http://localhost/api/reports/" + REPORT + "/share"), {
      params: Promise.resolve({ reportId: REPORT }),
    });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ links: [link()] });

    mocks.revokeReportShareLink.mockResolvedValue(link({ revokedAt: "2026-12-02T00:00:00.000Z" }));
    const revoked = await DELETE(
      new Request("http://localhost/api/reports/" + REPORT + "/share", {
        method: "DELETE",
        body: JSON.stringify({ id: LINK }),
      }),
      { params: Promise.resolve({ reportId: REPORT }) },
    );
    expect(revoked.status).toBe(200);
    expect(mocks.revokeReportShareLink).toHaveBeenCalledWith(expect.anything(), { id: LINK, reportId: REPORT });
  });
});
