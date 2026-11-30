import { buildFindingsTodo, type TodoTaskDraft } from "@seo/core";
import { JobError } from "@seo/shared";
import { asSeverity } from "./score-refresh";
import type { DomainStore } from "./store";

/**
 * F-T2-14, шаг `todo`: TO DO из находок прогона (§16.3).
 *
 * Задачи строятся детерминированно из findings (impact/effort — из реестра
 * правил), пишутся в `todo_tasks` с lifecycle-дедупом и дублируются в
 * `manifest.todo`, чтобы отчёт не зависел от чтения таблицы. Никакого LLM:
 * задача «переписать title» не должна зависеть от ответа модели.
 */

export const TODO_BUILD_LIMIT = 50;

export interface TodoBuildResult {
  projectId: string | null;
  host: string;
  totalFindings: number;
  tasks: TodoTaskDraft[];
  persisted: number;
}

export function todoHostFromUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export async function buildRunTodo(
  store: DomainStore,
  input: { runId: string; projectId: string | null; host: string },
): Promise<TodoBuildResult> {
  const findings = await store.listFindings(input.runId);
  const tasks = buildFindingsTodo(
    findings.map((finding) => ({
      ruleId: finding.ruleId,
      severity: asSeverity(finding.severity),
      url: finding.url,
      data: finding.data,
    })),
    {
      host: input.host,
      limit: TODO_BUILD_LIMIT,
    },
  );

  const persisted = input.projectId
    ? await store.upsertTodoTasks({
        projectId: input.projectId,
        runId: input.runId,
        tasks: tasks.map((task) => ({
          ...task,
          sourceKind: "audit",
          sourceRef: task.scopeRef,
        })),
      })
    : 0;

  return {
    projectId: input.projectId,
    host: input.host,
    totalFindings: findings.length,
    tasks,
    persisted,
  };
}

export function optionalProjectId(payload: Record<string, unknown>): string | null {
  const value = payload.projectId;
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0) {
    throw new JobError("validation", "todo_build: projectId должен быть непустой строкой");
  }
  return value;
}

/** Валидация projectId для шага: без проекта TO DO некуда писать. */
export function requireProjectId(payload: Record<string, unknown>): string {
  const value = payload.projectId;
  if (typeof value !== "string" || value.length === 0) {
    throw new JobError("validation", "todo_build: нужен payload.projectId");
  }
  return value;
}
