import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateApiRequest: vi.fn(),
  listApiProjects: vi.fn(),
  countApiProjects: vi.fn(),
  getApiProject: vi.fn(),
  listApiProjectRuns: vi.fn(),
  countApiProjectRuns: vi.fn(),
  getApiRun: vi.fn(),
  listApiRunFindings: vi.fn(),
  countApiRunFindings: vi.fn(),
  listRunScores: vi.fn(),
  listProjectKeywordSets: vi.fn(),
  listKeywordsBySet: vi.fn(),
  listNeuroMetricsDaily: vi.fn(),
  assertProjectAccess: vi.fn(),
}));

vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: mocks.authenticateApiRequest,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, callback: () => Promise<unknown>) => callback(),
}));
vi.mock("@seo/db", () => ({
  NotFoundError: class NotFoundError extends Error {},
  ForbiddenError: class ForbiddenError extends Error {},
  assertProjectAccess: mocks.assertProjectAccess,
  countApiProjectRuns: mocks.countApiProjectRuns,
  countApiProjects: mocks.countApiProjects,
  countApiRunFindings: mocks.countApiRunFindings,
  getApiProject: mocks.getApiProject,
  getApiRun: mocks.getApiRun,
  listApiProjectRuns: mocks.listApiProjectRuns,
  listApiProjects: mocks.listApiProjects,
  listApiRunFindings: mocks.listApiRunFindings,
  listKeywordsBySet: mocks.listKeywordsBySet,
  listNeuroMetricsDaily: mocks.listNeuroMetricsDaily,
  listProjectKeywordSets: mocks.listProjectKeywordSets,
  listRunScores: mocks.listRunScores,
}));

import { POST, GET, DELETE } from "./route";

const ACTOR = {
  userId: "u1",
  workspaceId: "w1",
  role: "user" as const,
};

function rpc(method: string, params?: unknown, id = 1) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer seo_test",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
  });
}

async function callTool(name: string, args: Record<string, unknown>) {
  const response = await POST(rpc("tools/call", { name, arguments: args }));
  return response.json() as Promise<{
    result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    error?: { code: number; message: string };
  }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authenticateApiRequest.mockResolvedValue({
    ok: true,
    actor: { ...ACTOR, keyId: "k1", keyName: "test", prefix: "seo_", scopes: ["read"], rateLimit: 60 },
    headers: {},
  });
  mocks.assertProjectAccess.mockResolvedValue({ id: "p1" });
  mocks.listApiProjects.mockResolvedValue([{ id: "p1", name: "Site", domain: "example.ru" }]);
  mocks.countApiProjects.mockResolvedValue(1);
  mocks.listApiProjectRuns.mockResolvedValue([]);
  mocks.countApiProjectRuns.mockResolvedValue(0);
  mocks.getApiRun.mockResolvedValue(null);
  mocks.listApiRunFindings.mockResolvedValue([]);
  mocks.countApiRunFindings.mockResolvedValue(0);
  mocks.listRunScores.mockResolvedValue([]);
  mocks.listProjectKeywordSets.mockResolvedValue([]);
  mocks.listKeywordsBySet.mockResolvedValue([]);
  mocks.listNeuroMetricsDaily.mockResolvedValue([]);
});

describe("MCP endpoint (спека mcp-server)", () => {
  it("initialize отвечает serverInfo", async () => {
    const response = await POST(rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0.0.1" },
    }));
    expect(response.status).toBe(200);
    const body = await response.json() as { result?: { serverInfo?: { name?: string } } };
    expect(body.result?.serverInfo?.name).toBe("seo-service");
  });

  it("tools/list отдаёт 8 read-only инструментов", async () => {
    const response = await POST(rpc("tools/list"));
    const body = await response.json() as { result?: { tools?: Array<{ name: string }> } };
    const names = (body.result?.tools ?? []).map((tool) => tool.name).sort();
    expect(names).toEqual([
      "get_neuro_metrics",
      "get_project",
      "get_run",
      "get_scores",
      "list_findings",
      "list_keywords",
      "list_projects",
      "list_runs",
    ]);
  });

  it("tools/call list_projects возвращает данные репозитория", async () => {
    const body = await callTool("list_projects", {});
    const payload = JSON.parse(body.result?.content?.[0]?.text ?? "{}") as {
      items?: Array<{ id: string }>;
      pagination?: { total: number };
    };
    expect(payload.items?.[0]?.id).toBe("p1");
    expect(payload.pagination?.total).toBe(1);
  });

  it("tools/call get_neuro_metrics вызывает listNeuroMetricsDaily с проектом", async () => {
    const body = await callTool("get_neuro_metrics", {
      projectId: "11111111-1111-4111-8111-111111111111",
      since: "2026-01-01",
    });
    expect(body.result?.isError).toBeUndefined();
    expect(mocks.listNeuroMetricsDaily).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: "11111111-1111-4111-8111-111111111111",
        since: "2026-01-01",
      }),
    );
  });

  it("401 от api-auth пробрасывается без MCP-обработки", async () => {
    mocks.authenticateApiRequest.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "unauthorized" }, { status: 401 }),
    });
    const response = await POST(rpc("tools/list"));
    expect(response.status).toBe(401);
  });

  it("неизвестный инструмент → ошибка (JSON-RPC error или isError)", async () => {
    const body = await callTool("drop_database", {});
    expect(body.error !== undefined || body.result?.isError === true).toBe(true);
  });

  it("GET/DELETE → 405 (stateless, только POST)", async () => {
    expect(GET().status).toBe(405);
    expect(DELETE().status).toBe(405);
  });
});
