import { randomUUID } from "node:crypto";
import type { Database } from "@seo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestContext } from "./test-support";
import { createStrategyAdvisorHandler, type StrategyAdvisorContext, type StrategyAdvisorResult } from "./strategy-advisor";
import type { ContentRunContext, ContentStore } from "./content-store";

import type * as DbModule from "@seo/db";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-26T10:00:00Z");

function runContext(overrides: Partial<ContentRunContext> = {}): ContentRunContext {
  return {
    db: {} as Database,
    actor: { userId: USER, workspaceId: WORKSPACE, role: "user" },
    projectId: PROJECT,
    manifest: { source: "test" },
    ...overrides,
  };
}

function setup(context = runContext()) {
  const test = createTestContext({
    kind: "strategy_advise",
    payload: { workspaceId: WORKSPACE, projectId: PROJECT },
  });
  test.ctx.queue.getWorkspaceId = vi.fn(async (runId: string) => runId === test.job.runId ? WORKSPACE : randomUUID());
  const contentStore: ContentStore = {
    withRun: vi.fn(async (runId: string, operation: (context: ContentRunContext) => Promise<unknown>) => {
      if (runId !== test.job.runId) throw new Error("unexpected runId");
      return operation(context);
    }) as ContentStore["withRun"],
  };
  const advisor = {
    advise: vi.fn<(input: StrategyAdvisorContext) => Promise<StrategyAdvisorResult>>(async () => ({
      projectId: PROJECT,
      created: 2,
      updated: 1,
      unchanged: 3,
    })),
  };
  const handler = createStrategyAdvisorHandler({ contentStore, advisor, now: () => NOW });
  return { advisor, contentStore, handler, ...test };
}

beforeEach(() => {
  scope.workspaceId = WORKSPACE;
});

describe("strategy advisor handler", () => {
  it("passes the authorized run scope and fixed time to the deterministic advisor", async () => {
    const { handler, advisor, ctx, contentStore, job } = setup();
    await expect(handler.handle(ctx)).resolves.toMatchObject({ completeness: 1 });
    expect(ctx.queue.getWorkspaceId).toHaveBeenCalledWith(job.runId);
    expect(contentStore.withRun).toHaveBeenCalledWith(job.runId, expect.any(Function));
    expect(advisor.advise).toHaveBeenCalledWith({
      ...runContext(),
      workspaceId: WORKSPACE,
      now: NOW,
    });
  });

  it("rejects malformed, wrong-lane and cross-tenant jobs before opening a run", async () => {
    const malformed = setup();
    malformed.ctx.job.payload = { workspaceId: WORKSPACE, projectId: PROJECT, extra: true };
    await expect(malformed.handler.handle(malformed.ctx)).rejects.toMatchObject({ code: "validation" });

    const lane = setup();
    lane.ctx.job.lane = "browser";
    await expect(lane.handler.handle(lane.ctx)).rejects.toMatchObject({ code: "validation" });

    const foreign = setup();
    foreign.ctx.job.payload = { workspaceId: randomUUID(), projectId: PROJECT };
    await expect(foreign.handler.handle(foreign.ctx)).rejects.toMatchObject({ code: "no_rights" });

    const brokerMismatch = setup();
    brokerMismatch.ctx.queue.getWorkspaceId = vi.fn(async () => randomUUID());
    await expect(brokerMismatch.handler.handle(brokerMismatch.ctx)).rejects.toMatchObject({ code: "no_rights" });

    const tenantMismatch = setup();
    scope.workspaceId = randomUUID();
    await expect(tenantMismatch.handler.handle(tenantMismatch.ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(malformed.contentStore.withRun).not.toHaveBeenCalled();
    expect(lane.contentStore.withRun).not.toHaveBeenCalled();
    expect(foreign.contentStore.withRun).not.toHaveBeenCalled();
    expect(brokerMismatch.contentStore.withRun).not.toHaveBeenCalled();
    expect(tenantMismatch.contentStore.withRun).not.toHaveBeenCalled();
  });

  it("rejects a run whose actor or project differs from the job payload", async () => {
    const foreignActor = setup(runContext({
      actor: { userId: USER, workspaceId: randomUUID(), role: "user" },
    }));
    await expect(foreignActor.handler.handle(foreignActor.ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(foreignActor.advisor.advise).not.toHaveBeenCalled();

    const foreignProject = setup(runContext({ projectId: randomUUID() }));
    await expect(foreignProject.handler.handle(foreignProject.ctx)).rejects.toMatchObject({ code: "no_rights" });
    expect(foreignProject.advisor.advise).not.toHaveBeenCalled();
  });

  it("honors cancellation and rejects an advisor result for another project", async () => {
    const cancelled = setup();
    cancelled.ctx.queue.isCancelRequested = vi.fn(async () => true);
    await expect(cancelled.handler.handle(cancelled.ctx)).rejects.toMatchObject({ code: "cancelled" });
    expect(cancelled.advisor.advise).not.toHaveBeenCalled();
    expect(cancelled.contentStore.withRun).not.toHaveBeenCalled();

    const aborted = setup();
    aborted.controller.abort();
    await expect(aborted.handler.handle(aborted.ctx)).rejects.toMatchObject({ code: "cancelled" });
    expect(aborted.contentStore.withRun).not.toHaveBeenCalled();

    const wrongResult = setup();
    wrongResult.advisor.advise.mockResolvedValue({ projectId: randomUUID(), created: 0, updated: 0, unchanged: 0 });
    await expect(wrongResult.handler.handle(wrongResult.ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
