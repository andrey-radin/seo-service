import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getLlmModel: vi.fn(),
  setLlmModelEnabled: vi.fn(),
  listLlmSettings: vi.fn(),
  setLlmSetting: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  getLlmModel: mocks.getLlmModel,
  setLlmModelEnabled: mocks.setLlmModelEnabled,
  listLlmSettings: mocks.listLlmSettings,
  setLlmSetting: mocks.setLlmSetting,
  writeAuditLog: mocks.writeAuditLog,
}));

import { POST } from "./route";

function request(body: object): Request {
  return new Request("http://localhost/api/admin/llm", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "admin", workspaceId: "workspace", role: "admin" });
  mocks.getLlmModel.mockResolvedValue({ id: "model-a", enabled: false, trainsOnData: true });
  mocks.setLlmModelEnabled.mockResolvedValue({ after: { id: "model-a", enabled: true } });
  mocks.listLlmSettings.mockResolvedValue([]);
  mocks.setLlmSetting.mockImplementation(async (_db, input) => ({ task: input.task, modelId: input.modelId, fallback: [] }));
  mocks.writeAuditLog.mockResolvedValue(undefined);
});

describe("LLM catalog administration", () => {
  it("enables a model without asking for a provider data-policy confirmation", async () => {
    const response = await POST(request({ action: "toggle", modelId: "model-a", enabled: true }));
    expect(response.status).toBe(200);
    expect(mocks.setLlmModelEnabled).toHaveBeenCalledWith({}, { modelId: "model-a", enabled: true });
    expect(mocks.writeAuditLog).toHaveBeenCalledOnce();
  });

  it("applies smart and simple models to the implemented task groups", async () => {
    const response = await POST(request({ action: "preset", complexModel: "smart", simpleModel: "simple" }));
    expect(response.status).toBe(200);
    expect(mocks.setLlmSetting).toHaveBeenCalledTimes(6);
    expect(mocks.setLlmSetting).toHaveBeenCalledWith({}, {
      workspaceId: "workspace", task: "content_generate", modelId: "smart", fallback: [],
    });
    expect(mocks.setLlmSetting).toHaveBeenCalledWith({}, {
      workspaceId: "workspace", task: "meta_tag_edit", modelId: "simple", fallback: [],
    });
  });

  it("rejects removed policy actions and prevents non-admin changes", async () => {
    expect((await POST(request({ action: "policy", mode: "strict" }))).status).toBe(400);
    expect((await POST(request({ action: "facts", modelId: "model-a", facts: {} }))).status).toBe(400);
    mocks.getCurrentUser.mockResolvedValue({ id: "user", workspaceId: "workspace", role: "member" });
    expect((await POST(request({ action: "toggle", modelId: "model-a", enabled: true }))).status).toBe(403);
    expect(mocks.setLlmModelEnabled).not.toHaveBeenCalled();
  });
});
