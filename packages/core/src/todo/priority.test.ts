import { describe, expect, it } from "vitest";
import {
  aggregateTodoTasks,
  buildReportSection,
  buildTaskKey,
  computePriority,
  decideTransition,
  resolveImpactEffort,
  type TodoCandidate,
} from "./priority";

describe("TO DO priority (§16.3)", () => {
  it("matches the formula 10×(0.65×impact + 0.35×(11−effort))", () => {
    expect(computePriority(9, 2)).toBeCloseTo(90, 2);
    expect(computePriority(5, 3)).toBeCloseTo(60.5, 2);
    expect(computePriority(10, 1)).toBeCloseTo(100, 2);
    expect(computePriority(1, 10)).toBeCloseTo(10, 2);
  });

  it("clamps impact/effort to 1..10", () => {
    expect(computePriority(0, 0)).toBeCloseTo(computePriority(1, 1), 4);
    expect(computePriority(99, 99)).toBeCloseTo(computePriority(10, 10), 4);
  });

  it("uses scoring_config.rule_impact overrides", () => {
    const resolved = resolveImpactEffort("title_missing", { impact: 9, effort: 2 }, {
      ruleImpact: { title_missing: { impact: 3, effort: 8 } },
    });
    expect(resolved).toEqual({ impact: 3, effort: 8 });
  });

  it("falls back to rule registry defaults", () => {
    expect(resolveImpactEffort("unknown_rule", { impact: 6, effort: 4 })).toEqual({
      impact: 6,
      effort: 4,
    });
  });
});

describe("TO DO aggregation", () => {
  const candidates: TodoCandidate[] = [
    {
      ruleId: "title_missing",
      severity: "critical",
      scope: "site",
      scopeRef: "example.ru",
      titleRu: "Отсутствует title",
      affected: ["https://example.ru/a"],
      impact: 9,
      effort: 2,
    },
    {
      ruleId: "title_missing",
      severity: "critical",
      scope: "site",
      scopeRef: "example.ru",
      titleRu: "Отсутствует title",
      affected: ["https://example.ru/b", "https://example.ru/a"],
      impact: 9,
      effort: 2,
    },
    {
      ruleId: "img_alt_missing",
      severity: "info",
      scope: "page",
      scopeRef: "https://example.ru/c",
      titleRu: "Изображения без alt",
      affected: ["https://example.ru/c"],
      impact: 3,
      effort: 2,
    },
  ];

  it("creates one task per (rule_id + scope + scope_ref)", () => {
    const tasks = aggregateTodoTasks(candidates);
    expect(tasks).toHaveLength(2);
    const titleTask = tasks.find((task) => task.ruleId === "title_missing")!;
    expect(titleTask.affected).toEqual(["https://example.ru/a", "https://example.ru/b"]);
  });

  it("orders by priority descending by default", () => {
    const tasks = aggregateTodoTasks(candidates);
    expect(tasks[0]!.ruleId).toBe("title_missing");
    expect(tasks[0]!.priority).toBeGreaterThan(tasks[1]!.priority);
  });

  it("builds a stable task key", () => {
    const key = buildTaskKey({ ruleId: "title_missing", scope: "site", scopeRef: "example.ru" });
    expect(key).toBe(buildTaskKey({ ruleId: "title_missing", scope: "site", scopeRef: "example.ru" }));
    expect(key).not.toBe(buildTaskKey({ ruleId: "title_missing", scope: "page", scopeRef: "example.ru" }));
  });

  it("limits report section size", () => {
    const tasks = aggregateTodoTasks(candidates);
    expect(buildReportSection(tasks, 1).tasks).toHaveLength(1);
    expect(buildReportSection(tasks).titleRu).toBe("Приоритетные задачи");
  });
});

describe("TO DO lifecycle (§16.3)", () => {
  it("creates a task when a finding appears first time", () => {
    expect(decideTransition(null, true)).toEqual({ action: "create", status: "open" });
  });

  it("resolves automatically when the finding disappears", () => {
    expect(
      decideTransition({ status: "open", ignoreReason: null, seenInRun: true }, false),
    ).toEqual({ action: "resolve_auto", status: "resolved_auto" });
  });

  it("reopens on regression from done/resolved_auto", () => {
    expect(
      decideTransition({ status: "resolved_auto", ignoreReason: null, seenInRun: false }, true),
    ).toEqual({ action: "reopen", status: "open" });
    expect(
      decideTransition({ status: "done", ignoreReason: null, seenInRun: true }, true),
    ).toEqual({ action: "reopen", status: "open" });
  });

  it("keeps ignored tasks ignored and done tasks done when finding is gone", () => {
    expect(
      decideTransition({ status: "ignored", ignoreReason: "не наш кейс", seenInRun: true }, true),
    ).toEqual({ action: "noop", status: "ignored" });
    expect(
      decideTransition({ status: "done", ignoreReason: null, seenInRun: false }, false),
    ).toEqual({ action: "noop", status: "done" });
  });
});
