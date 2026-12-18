import { describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import type { Database } from "../client";
import type * as ClientModule from "../client";
import { ActionValidationError, listProjectActions, listProjectAssignees, updateProjectAction } from "./actions";

vi.mock("../client", async (importOriginal) => ({
  ...await importOriginal<typeof ClientModule>(),
  currentWorkspaceId: () => "11111111-1111-4111-8111-111111111111",
}));

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const ACTION = "33333333-3333-4333-8333-333333333333";
const ASSIGNEE = "44444444-4444-4444-8444-444444444444";
const ACTOR = { workspaceId: WORKSPACE, userId: ASSIGNEE, role: "admin" as const };
const NOW = new Date("2026-11-29T10:00:00.000Z");

function database(results: unknown[][]) {
  let index = 0;
  const conditions: SQL[] = [];
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const finish = () => Promise.resolve(results[index++] ?? []);
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn((condition: SQL) => { conditions.push(condition); return chain; });
  chain.orderBy = vi.fn(() => chain);
  chain.limit = vi.fn(() => finish());
  chain.for = vi.fn(() => finish());
  chain.then = vi.fn((resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
    finish().then(resolve, reject),
  );
  chain.update = vi.fn(() => chain);
  chain.set = vi.fn(() => chain);
  chain.returning = vi.fn(() => finish());
  const db = {
    ...chain,
    transaction: vi.fn(async (callback: (tx: Database) => Promise<unknown>) => callback(chain as unknown as Database)),
  } as unknown as Database;
  return { db, conditions };
}

function storedAction(overrides: Record<string, unknown> = {}) {
  return {
    id: ACTION,
    projectId: PROJECT,
    taskKey: "task-key",
    sourceKind: "audit",
    sourceRef: "example.test",
    ruleId: "img_alt_missing",
    scope: "site",
    scopeRef: "example.test",
    titleRu: "Исправить alt",
    impact: 7,
    effort: 3,
    priority: 72.5,
    affected: ["https://example.test/"],
    status: "open",
    assigneeId: null,
    dueDate: null,
    firstSeenRun: null,
    lastSeenRun: null,
    resolvedRun: null,
    ignoreReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("action center reads", () => {
  it("lists project actions by priority and workspace assignees", async () => {
    const fake = database([[storedAction()], [{ id: ASSIGNEE, name: "Editor", email: "editor@example.test" }]]);
    const actions = await listProjectActions(fake.db, ACTOR, { projectId: PROJECT });
    const assignees = await listProjectAssignees(fake.db, ACTOR);
    expect(actions).toHaveLength(1);
    expect(assignees).toEqual([{ id: ASSIGNEE, name: "Editor", email: "editor@example.test" }]);
  });
});

describe("updateProjectAction", () => {
  it("updates status, assignee and due date inside the project scope", async () => {
    const fake = database([[storedAction()], [{ id: ASSIGNEE }], [storedAction({ status: "in_progress", assigneeId: ASSIGNEE, dueDate: "2026-12-15" })]]);
    const result = await updateProjectAction(fake.db, ACTOR, PROJECT, ACTION, {
      status: "in_progress",
      assigneeId: ASSIGNEE,
      dueDate: "2026-12-15",
    });
    expect(result.status).toBe("in_progress");
    expect(result.assigneeId).toBe(ASSIGNEE);
    expect(result.dueDate).toBe("2026-12-15");
    expect(fake.conditions.length).toBeGreaterThanOrEqual(3);
  });

  it("requires a reason when ignoring and stores it", async () => {
    const fake = database([[storedAction()], [storedAction({ status: "ignored", ignoreReason: "Не приоритет" })]]);
    const result = await updateProjectAction(fake.db, ACTOR, PROJECT, ACTION, {
      status: "ignored",
      ignoreReason: "Не приоритет",
    });
    expect(result.status).toBe("ignored");
    expect(result.ignoreReason).toBe("Не приоритет");
  });

  it("rejects an assignee outside the workspace", async () => {
    const fake = database([[storedAction()], []]);
    await expect(updateProjectAction(fake.db, ACTOR, PROJECT, ACTION, { assigneeId: ASSIGNEE }))
      .rejects.toBeInstanceOf(ActionValidationError);
  });

  it("rejects missing actions and empty patches", async () => {
    const missing = database([[]]);
    await expect(updateProjectAction(missing.db, ACTOR, PROJECT, ACTION, { status: "done" }))
      .rejects.toBeInstanceOf(ActionValidationError);
    const empty = database([]);
    await expect(updateProjectAction(empty.db, ACTOR, PROJECT, ACTION, {}))
      .rejects.toBeInstanceOf(ActionValidationError);
  });
});
