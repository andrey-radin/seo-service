import { describe, expect, it } from "vitest";
import { actionPatchSchema, actionView, type ActionRow } from "./actions";

const row: ActionRow = {
  id: "11111111-1111-4111-8111-111111111111",
  projectId: "22222222-2222-4222-8222-222222222222",
  taskKey: "task-key",
  sourceKind: "audit",
  sourceRef: "wolfrus.ru",
  ruleId: "img_alt_missing",
  scope: "site",
  scopeRef: "wolfrus.ru",
  titleRu: "Исправить alt изображения",
  impact: 7,
  effort: 3,
  priority: 72.5,
  affected: ["https://wolfrus.ru/", "https://wolfrus.ru/blog/"],
  status: "open",
  assigneeId: null,
  dueDate: null,
  firstSeenRun: null,
  lastSeenRun: null,
  resolvedRun: null,
  ignoreReason: null,
  createdAt: new Date("2026-11-29T10:00:00.000Z"),
  updatedAt: new Date("2026-11-29T10:00:00.000Z"),
};

describe("action center DTO", () => {
  it("exposes only the safe action surface", () => {
    expect(actionView(row)).toEqual({
      id: row.id,
      title: row.titleRu,
      ruleId: row.ruleId,
      scope: row.scope,
      priority: row.priority,
      affected: row.affected,
      status: row.status,
      assigneeId: null,
      dueDate: null,
      sourceKind: "audit",
      firstSeenRun: null,
      lastSeenRun: null,
      updatedAt: "2026-11-29T10:00:00.000Z",
    });
  });
});

describe("action patch validation", () => {
  it("accepts status, assignee and due date changes", () => {
    expect(actionPatchSchema.parse({
      status: "in_progress",
      assigneeId: "33333333-3333-4333-8333-333333333333",
      dueDate: "2026-12-15",
    })).toEqual({
      status: "in_progress",
      assigneeId: "33333333-3333-4333-8333-333333333333",
      dueDate: "2026-12-15",
    });
  });

  it("requires a reason when ignoring an action", () => {
    expect(actionPatchSchema.safeParse({ status: "ignored" }).success).toBe(false);
    expect(actionPatchSchema.parse({ status: "ignored", ignoreReason: "Осознанное решение" }))
      .toEqual({ status: "ignored", ignoreReason: "Осознанное решение" });
  });

  it("rejects empty patches and automated statuses", () => {
    expect(actionPatchSchema.safeParse({}).success).toBe(false);
    expect(actionPatchSchema.safeParse({ status: "resolved_auto" }).success).toBe(false);
  });
});
