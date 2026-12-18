import { describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  assertProjectAccess: vi.fn(),
  listKeywordSets: vi.fn(),
  listKeywordsBySet: vi.fn(),
  listWordstatFrequencies: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  assertProjectAccess: mocks.assertProjectAccess,
  listKeywordSets: mocks.listKeywordSets,
  listKeywordsBySet: mocks.listKeywordsBySet,
  listWordstatFrequencies: mocks.listWordstatFrequencies,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, callback: (db: unknown) => Promise<unknown>) => callback({}),
}));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));

import { GET } from "./route";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SET = "22222222-2222-4222-8222-222222222222";

function context() {
  return { params: Promise.resolve({ projectId: PROJECT }) };
}

describe("prompt-ideas API", () => {
  it("требует авторизацию и валидный набор фраз", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const unauth = await GET(new Request(`http://localhost/api/projects/${PROJECT}/prompt-ideas`), context());
    expect(unauth.status).toBe(401);

    mocks.getCurrentUser.mockResolvedValue({ id: "u1", workspaceId: "w1", role: "admin" });
    const invalid = await GET(
      new Request(`http://localhost/api/projects/${PROJECT}/prompt-ideas?keywordSetId=bad`),
      context(),
    );
    expect(invalid.status).toBe(400);
  });

  it("без keywordSetId отдаёт список наборов фраз", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", workspaceId: "w1", role: "admin" });
    mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
    mocks.listKeywordSets.mockResolvedValue([
      { id: SET, name: "Ядро", source: "manual", createdAt: new Date() },
    ]);
    const response = await GET(
      new Request(`http://localhost/api/projects/${PROJECT}/prompt-ideas`),
      context(),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sets: [{ id: SET, name: "Ядро", source: "manual" }] });
  });

  it("с keywordSetId строит промпты из фраз и частот Wordstat", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", workspaceId: "w1", role: "admin" });
    mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
    mocks.listKeywordsBySet.mockResolvedValue([
      { keywordId: "k1", phrase: "купить пластиковые окна" },
    ]);
    mocks.listWordstatFrequencies.mockResolvedValue([
      { phrase: "купить пластиковые окна", region: "213", freqType: "base", shows: 1_200, collectedAt: new Date() },
    ]);
    const response = await GET(
      new Request(`http://localhost/api/projects/${PROJECT}/prompt-ideas?keywordSetId=${SET}&brand=Acme`),
      context(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      totals: { phrases: number; prompts: number; withFrequency: number };
      clusters: Array<{ leaderPhrase: string; frequency: number | null; prompts: Array<{ text: string }> }>;
    };
    expect(body.totals).toMatchObject({ phrases: 1, withFrequency: 1 });
    expect(body.totals.prompts).toBeGreaterThan(0);
    expect(body.clusters[0]).toMatchObject({ leaderPhrase: "купить пластиковые окна", frequency: 1_200 });
    expect(body.clusters[0]?.prompts.some((prompt) => prompt.text.includes("окна"))).toBe(true);
    expect(mocks.listWordstatFrequencies).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      region: "213",
    }));
  });
});
