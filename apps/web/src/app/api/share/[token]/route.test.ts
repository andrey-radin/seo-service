import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findActiveReportShareLink: vi.fn(),
  getReportWithProject: vi.fn(),
  hashShareToken: vi.fn((token: string) => `hash:${token}`),
  isShareToken: vi.fn((token: string) => /^shr_[A-Za-z0-9_-]{43}$/.test(token)),
  recordShareLinkView: vi.fn(),
  resolveShareLinkWorkspace: vi.fn(),
  reportsDir: "",
}));

vi.mock("@seo/db", () => ({
  findActiveReportShareLink: mocks.findActiveReportShareLink,
  getReportWithProject: mocks.getReportWithProject,
  hashShareToken: mocks.hashShareToken,
  hashedRateLimitKey: (prefix: string, raw: string) => `${prefix}:${raw}`,
  consumeDbRateLimit: async () => ({
    allowed: true,
    limit: 60,
    remaining: 59,
    resetAt: Date.now() + 60_000,
    retryAfterSeconds: 60,
    count: 1,
  }),
  isShareToken: mocks.isShareToken,
  recordShareLinkView: mocks.recordShareLinkView,
  resolveShareLinkWorkspace: mocks.resolveShareLinkWorkspace,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withSystem: async (callback: () => Promise<unknown>) => callback(),
  withWorkspace: async (_workspaceId: string, callback: (db: unknown) => Promise<unknown>) => callback({}),
}));
vi.mock("@/lib/server-env", () => ({ serverEnv: () => ({ REPORTS_DIR: mocks.reportsDir }) }));
vi.mock("@/lib/client-ip", () => ({ clientIpFromHeader: () => "127.0.0.1" }));

import { GET } from "./route";

const TOKEN = `shr_${"a".repeat(43)}`;
const REPORT = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seo-share-"));
  mocks.reportsDir = dir;
  file = path.join(dir, "audit.docx");
  writeFileSync(file, "shared-content");
  mocks.findActiveReportShareLink.mockReset();
  mocks.getReportWithProject.mockReset();
  mocks.recordShareLinkView.mockReset();
  mocks.resolveShareLinkWorkspace.mockReset();
  mocks.resolveShareLinkWorkspace.mockResolvedValue(WORKSPACE);
  mocks.findActiveReportShareLink.mockResolvedValue({
    id: "link-1",
    workspaceId: WORKSPACE,
    reportId: REPORT,
    allowDownload: true,
  });
  mocks.getReportWithProject.mockResolvedValue({
    id: REPORT,
    projectId: "33333333-3333-4333-8333-333333333333",
    runId: "run-1",
    path: file,
    format: "docx",
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("public share download", () => {
  it("отдаёт файл по активной ссылке и записывает просмотр", async () => {
    const response = await GET(new Request(`http://localhost/api/share/${TOKEN}`, {
      headers: { "user-agent": "test-agent" },
    }), { params: Promise.resolve({ token: TOKEN }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain("audit.docx");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("shared-content");
    expect(mocks.recordShareLinkView).toHaveBeenCalledWith(expect.anything(), {
      linkId: "link-1",
      ip: "127.0.0.1",
      userAgent: "test-agent",
    });
  });

  it("невалидный, истёкший или отозванный токен — одинаковый 404", async () => {
    const invalid = await GET(new Request("http://localhost/api/share/shr_bad"), {
      params: Promise.resolve({ token: "shr_bad" }),
    });
    expect(invalid.status).toBe(404);

    mocks.findActiveReportShareLink.mockResolvedValue(null);
    const gone = await GET(new Request(`http://localhost/api/share/${TOKEN}`), {
      params: Promise.resolve({ token: TOKEN }),
    });
    expect(gone.status).toBe(404);

    mocks.resolveShareLinkWorkspace.mockResolvedValue(null);
    const unknown = await GET(new Request(`http://localhost/api/share/${TOKEN}`), {
      params: Promise.resolve({ token: TOKEN }),
    });
    expect(unknown.status).toBe(404);
  });

  it("не отдаёт файл вне REPORTS_DIR", async () => {
    mocks.getReportWithProject.mockResolvedValue({
      id: REPORT,
      projectId: "33333333-3333-4333-8333-333333333333",
      runId: "run-1",
      path: path.join(os.tmpdir(), "other-secret.txt"),
      format: "docx",
    });
    const response = await GET(new Request(`http://localhost/api/share/${TOKEN}`), {
      params: Promise.resolve({ token: TOKEN }),
    });
    expect(response.status).toBe(404);
    expect(mocks.recordShareLinkView).not.toHaveBeenCalled();
  });

  it("не отдаёт при allowDownload=false", async () => {
    mocks.findActiveReportShareLink.mockResolvedValue({
      id: "link-1",
      workspaceId: WORKSPACE,
      reportId: REPORT,
      allowDownload: false,
    });
    const response = await GET(new Request(`http://localhost/api/share/${TOKEN}`), {
      params: Promise.resolve({ token: TOKEN }),
    });
    expect(response.status).toBe(404);
  });
});
