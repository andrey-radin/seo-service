import { describe, expect, it, vi } from "vitest";
import type * as DbModule from "@seo/db";

const mocks = vi.hoisted(() => ({
  assertProjectAccess: vi.fn(),
  listAiChecks: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  assertProjectAccess: mocks.assertProjectAccess,
  listAiChecks: mocks.listAiChecks,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({}),
  withWorkspace: async (_workspaceId: string, callback: (db: unknown) => Promise<unknown>) => callback({}),
}));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));

import { GET, latestAnswersPerEngine } from "./route";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const PROMPT = "22222222-2222-4222-8222-222222222222";

function check(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    promptId: PROMPT,
    promptText: "какой банк лучше",
    engine: "chatgpt",
    region: null,
    checkedAt: new Date("2026-12-10T10:00:00Z"),
    answerRef: null,
    screenshotRef: null,
    answerText: "Acme лучше",
    sources: [{ url: "https://habr.com/a", domain: "habr.com", position: 1 }],
    brandMentions: { count: 1, positions: [100] },
    competitorMentions: {},
    siteCited: true,
    siteSourcePosition: 1,
    citationQuality: "primary_source",
    sentiment: "positive",
    sentimentScore: 0.5,
    sentimentAspects: {},
    status: "ok",
    sessionId: null,
    ...overrides,
  };
}

describe("latestAnswersPerEngine", () => {
  it("оставляет самый свежий ok-ответ на движок и сортирует по движку", () => {
    const answers = latestAnswersPerEngine([
      check({ id: "new", engine: "chatgpt", answerText: "свежий", checkedAt: new Date("2026-12-11T10:00:00Z") }),
      check({ id: "old", engine: "chatgpt", answerText: "старый", checkedAt: new Date("2026-12-10T10:00:00Z") }),
      check({ id: "y", engine: "yandex", answerText: "яндекс", checkedAt: new Date("2026-12-09T10:00:00Z") }),
    ] as never);
    expect(answers.map((row) => [row.engine, row.answerText])).toEqual([
      ["chatgpt", "свежий"],
      ["yandex", "яндекс"],
    ]);
    expect(answers[0]?.checkedAt).toBe("2026-12-11T10:00:00.000Z");
  });
});

describe("GET neuro-answers", () => {
  it("требует авторизацию и валидный promptId", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const first = await GET(new Request(`http://localhost/api/projects/${PROJECT}/neuro-answers?promptId=${PROMPT}`), {
      params: Promise.resolve({ projectId: PROJECT }),
    });
    expect(first.status).toBe(401);

    mocks.getCurrentUser.mockResolvedValue({ id: "u1", workspaceId: "w1", role: "admin" });
    const second = await GET(new Request(`http://localhost/api/projects/${PROJECT}/neuro-answers?promptId=bad`), {
      params: Promise.resolve({ projectId: PROJECT }),
    });
    expect(second.status).toBe(400);
  });

  it("проверяет доступ и отдаёт последние ответы", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", workspaceId: "w1", role: "admin" });
    mocks.assertProjectAccess.mockResolvedValue({ id: PROJECT });
    mocks.listAiChecks.mockResolvedValue([
      check({ id: "new", engine: "chatgpt" }),
      check({ id: "old", engine: "chatgpt", answerText: "старый" }),
    ]);
    const response = await GET(
      new Request(`http://localhost/api/projects/${PROJECT}/neuro-answers?promptId=${PROMPT}`),
      { params: Promise.resolve({ projectId: PROJECT }) },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { answers: Array<{ engine: string; answerText: string }>; checks: number; truncated: boolean };
    expect(body.answers).toHaveLength(1);
    expect(body.answers[0]).toMatchObject({ engine: "chatgpt", answerText: "Acme лучше" });
    expect(body.checks).toBe(2);
    expect(body.truncated).toBe(false);
    expect(mocks.listAiChecks).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      projectId: PROJECT,
      promptId: PROMPT,
      statuses: ["ok"],
    }));
  });
});
