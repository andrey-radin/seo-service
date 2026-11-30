import { describe, expect, it } from "vitest";
import { buildRunTodo, optionalProjectId, requireProjectId, todoHostFromUrl } from "./todo-build";
import { createMemoryStore, seedPage } from "./test-support";

/** F-T2-14: шаг `todo` строит задачи из находок и пишет их в `todo_tasks`. */

describe("buildRunTodo", () => {
  it("агрегирует находки по правилу и пишет задачи в стор", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    state.findings = [
      {
        id: "f1",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/",
        evidenceRefs: [],
        data: { message: "Нет H1" },
      },
      {
        id: "f2",
        ruleId: "h1_missing",
        severity: "critical",
        url: "https://site.test/about",
        evidenceRefs: [],
        data: { message: "Нет H1" },
      },
      {
        id: "f3",
        ruleId: "thin_content",
        severity: "warning",
        url: "https://site.test/about",
        evidenceRefs: [],
        data: { message: "Мало текста" },
      },
    ];

    const result = await buildRunTodo(store, {
      runId: "run-1",
      projectId: "project-1",
      host: "site.test",
    });

    expect(result.totalFindings).toBe(3);
    expect(result.tasks).toHaveLength(2);
    expect(result.persisted).toBe(2);
    expect(state.todoTasks.size).toBe(2);

    const h1 = result.tasks.find((task) => task.ruleId === "h1_missing")!;
    expect(h1.affected).toHaveLength(2);
    expect(h1.scope).toBe("site");
    expect(h1.scopeRef).toBe("site.test");

    const stored = [...state.todoTasks.values()].find((task) => task.ruleId === "h1_missing")!;
    expect(stored.projectId).toBe("project-1");
    expect(stored.sourceKind).toBe("audit");
  });

  it("без проекта строит отчёт, но не сохраняет задачи", async () => {
    const { store, state } = createMemoryStore();
    state.findings = [{
      id: "f1", ruleId: "h1_missing", severity: "critical",
      url: "https://site.test/", evidenceRefs: [], data: { message: "Нет H1" },
    }];
    const result = await buildRunTodo(store, { runId: "run-1", projectId: null, host: "site.test" });
    expect(result.tasks).toHaveLength(1);
    expect(result.persisted).toBe(0);
    expect(state.todoTasks.size).toBe(0);
  });

  it("без находок не пишет ничего", async () => {
    const { store, state } = createMemoryStore();
    const result = await buildRunTodo(store, {
      runId: "run-1",
      projectId: "project-1",
      host: "site.test",
    });
    expect(result.tasks).toEqual([]);
    expect(result.persisted).toBe(0);
    expect(state.todoTasks.size).toBe(0);
  });
});

describe("todoHostFromUrl", () => {
  it("извлекает хост и терпит не-URL", () => {
    expect(todoHostFromUrl("https://site.test/a")).toBe("site.test");
    expect(todoHostFromUrl("not a url")).toBe("not a url");
  });
});

describe("optionalProjectId", () => {
  it("разрешает отсутствие проекта, но отвергает пустую строку", () => {
    expect(optionalProjectId({})).toBeNull();
    expect(optionalProjectId({ projectId: "project-1" })).toBe("project-1");
    expect(() => optionalProjectId({ projectId: "" })).toThrow();
  });
});

describe("requireProjectId", () => {
  function errorOf(input: Record<string, unknown>): unknown {
    try {
      requireProjectId(input);
      return null;
    } catch (error) {
      return error;
    }
  }

  it("требует projectId", () => {
    expect(requireProjectId({ projectId: "project-1" })).toBe("project-1");
    expect(errorOf({})).toMatchObject({ code: "validation" });
    expect(errorOf({ projectId: "" })).toMatchObject({ code: "validation" });
  });
});
