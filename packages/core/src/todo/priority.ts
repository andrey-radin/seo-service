import type { Severity } from "@seo/shared";
import { contentHash } from "@seo/shared";

/**
 * TO DO (§16.3): приоритет, агрегация и lifecycle задач.
 *   priority = 10 × (0.65 × impact + 0.35 × (11 − effort))
 * impact/effort — из реестра правил с переопределением через scoring_config.rule_impact
 * (версионируется). severity floor: critical никогда не опускается ниже порога.
 */

export const TODO_VERSION = "1.0.0";

export type TodoScope = "site" | "url_group" | "page";
export type TodoStatus = "open" | "in_progress" | "done" | "ignored" | "resolved_auto";

export interface RuleImpactEntry {
  impact: number;
  effort: number;
}

export interface TodoPriorityConfig {
  /** Переопределения из scoring_config.rule_impact. */
  ruleImpact?: Readonly<Record<string, RuleImpactEntry>>;
  defaultImpactEffort?: RuleImpactEntry;
  /** Приоритет не может быть ниже этого значения для critical. */
  criticalFloor?: number;
}

export const DEFAULT_IMPACT_EFFORT: RuleImpactEntry = { impact: 5, effort: 3 };
export const DEFAULT_CRITICAL_FLOOR = 60;

export function clampScale(value: number, min = 1, max = 10): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** §16.3 — формула приоритета (0..100). */
export function computePriority(impact: number, effort: number): number {
  const i = clampScale(impact);
  const e = clampScale(effort);
  return Math.round(10 * (0.65 * i + 0.35 * (11 - e)) * 100) / 100;
}

export function resolveImpactEffort(
  ruleId: string,
  defaults: RuleImpactEntry,
  config: TodoPriorityConfig = {},
): RuleImpactEntry {
  const override = config.ruleImpact?.[ruleId];
  if (override) {
    return { impact: clampScale(override.impact), effort: clampScale(override.effort) };
  }
  const fallback = config.defaultImpactEffort ?? DEFAULT_IMPACT_EFFORT;
  return {
    impact: clampScale(defaults.impact ?? fallback.impact),
    effort: clampScale(defaults.effort ?? fallback.effort),
  };
}

export interface TodoCandidate {
  ruleId: string;
  severity: Severity;
  scope: TodoScope;
  /** Для scope=page — URL; для url_group — id группы; для site — домен. */
  scopeRef: string;
  titleRu: string;
  /** Затронутые URL (для site/url_group — список, который показывается в задаче). */
  affected: readonly string[];
  /** impact/effort из реестра правил (переопределяются rule_impact). */
  impact?: number;
  effort?: number;
}

export interface TodoTaskDraft {
  taskKey: string;
  ruleId: string;
  severity: Severity;
  scope: TodoScope;
  scopeRef: string;
  titleRu: string;
  affected: string[];
  impact: number;
  effort: number;
  priority: number;
}

/** Дедуп-ключ задачи: одна задача на (rule_id + scope + scope_ref). */
export function buildTaskKey(candidate: Pick<TodoCandidate, "ruleId" | "scope" | "scopeRef">): string {
  return contentHash({ ruleId: candidate.ruleId, scope: candidate.scope, scopeRef: candidate.scopeRef });
}

export interface AggregateOptions extends TodoPriorityConfig {
  /** Возвращать ли задачи ниже приоритетом первыми? По умолчанию — по убыванию. */
  order?: "desc" | "asc";
  limit?: number;
}

export function aggregateTodoTasks(
  candidates: readonly TodoCandidate[],
  options: AggregateOptions = {},
): TodoTaskDraft[] {
  const byKey = new Map<string, TodoTaskDraft>();

  for (const candidate of candidates) {
    const key = buildTaskKey(candidate);
    const impactEffort = resolveImpactEffort(
      candidate.ruleId,
      {
        impact: candidate.impact ?? DEFAULT_IMPACT_EFFORT.impact,
        effort: candidate.effort ?? DEFAULT_IMPACT_EFFORT.effort,
      },
      options,
    );
    const priority = computePriority(impactEffort.impact, impactEffort.effort);

    const existing = byKey.get(key);
    if (existing) {
      for (const url of candidate.affected) {
        if (!existing.affected.includes(url)) existing.affected.push(url);
      }
      continue;
    }
    byKey.set(key, {
      taskKey: key,
      ruleId: candidate.ruleId,
      severity: candidate.severity,
      scope: candidate.scope,
      scopeRef: candidate.scopeRef,
      titleRu: candidate.titleRu,
      affected: [...new Set(candidate.affected)],
      impact: impactEffort.impact,
      effort: impactEffort.effort,
      priority,
    });
  }

  const tasks = [...byKey.values()];
  tasks.sort((a, b) =>
    options.order === "asc"
      ? a.priority - b.priority || a.taskKey.localeCompare(b.taskKey)
      : b.priority - a.priority || a.taskKey.localeCompare(b.taskKey),
  );
  return options.limit ? tasks.slice(0, options.limit) : tasks;
}

// ---------------------------------------------------------------------------
// Lifecycle (§16.3): open→in_progress→done|ignored; исчез → resolved_auto;
// регресс → reopen; ignored persists с причиной.
// ---------------------------------------------------------------------------

export interface TodoTaskState {
  status: TodoStatus;
  ignoreReason: string | null;
  seenInRun: boolean;
}

export type TodoTransition =
  | { action: "create"; status: "open" }
  | { action: "update"; status: TodoStatus }
  | { action: "resolve_auto"; status: "resolved_auto" }
  | { action: "reopen"; status: "open" }
  | { action: "noop"; status: TodoStatus };

/**
 * @param current  существующая задача (null — новая)
 * @param foundNow finding присутствует в текущем сопоставимом прогоне
 */
export function decideTransition(
  current: TodoTaskState | null,
  foundNow: boolean,
): TodoTransition {
  if (!current) {
    return foundNow ? { action: "create", status: "open" } : { action: "noop", status: "resolved_auto" };
  }

  if (foundNow) {
    if (current.status === "resolved_auto" || current.status === "done") {
      // Регресс: проблема снова обнаружена — переоткрываем.
      return { action: "reopen", status: "open" };
    }
    // ignored persists: ручное решение не перетирается автоматикой.
    if (current.status === "ignored") return { action: "noop", status: "ignored" };
    if (current.status === "in_progress") return { action: "noop", status: "in_progress" };
    return { action: "noop", status: "open" };
  }

  // Finding исчез.
  if (current.status === "ignored" || current.status === "done") {
    return { action: "noop", status: current.status };
  }
  return { action: "resolve_auto", status: "resolved_auto" };
}

export interface TodoSectionForReport {
  titleRu: string;
  tasks: TodoTaskDraft[];
}

/** Секция «Приоритетные задачи» для отчёта (§16.3). */
export function buildReportSection(tasks: readonly TodoTaskDraft[], limit = 10): TodoSectionForReport {
  return {
    titleRu: "Приоритетные задачи",
    tasks: tasks.slice(0, limit),
  };
}
