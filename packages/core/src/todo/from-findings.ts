import type { Severity } from "@seo/shared";
import { RULES_BY_ID } from "../rules/index";
import { aggregateTodoTasks, type TodoCandidate, type TodoTaskDraft } from "./priority";

/**
 * TO DO из находок аудита (§16.3).
 *
 * Источник — findings краула/проверок. Задача агрегируется по правилу:
 * `scope=site` (по умолчанию) даёт одну задачу на правило со списком
 * затронутых URL, `scope=page` — задачу на каждую пару (правило, URL).
 * impact/effort берутся из реестра правил, приоритет считает `aggregateTodoTasks`.
 *
 * Находки без URL не выбрасываются: они попадают в задачу правила с пустым
 * `affected`, иначе «сайтовая» проблема молча исчезла бы из TO DO.
 */

export interface FindingInput {
  ruleId: string;
  severity: Severity;
  url: string | null;
  data: Record<string, unknown>;
}

export interface FindingsTodoOptions {
  /** Домен/хост проекта — scopeRef для site-задач. */
  host: string;
  scope?: "site" | "page";
  /** Максимум задач (по умолчанию 50). */
  limit?: number;
}

function findingTitle(finding: FindingInput): string {
  const message = finding.data.message;
  if (typeof message === "string" && message.trim().length > 0) return message.trim();
  return finding.ruleId;
}

export function todoCandidatesFromFindings(
  findings: readonly FindingInput[],
  options: FindingsTodoOptions,
): TodoCandidate[] {
  const scope = options.scope ?? "site";
  const candidates: TodoCandidate[] = [];

  for (const finding of findings) {
    const rule = RULES_BY_ID.get(finding.ruleId);
    const scopeRef = scope === "page" ? (finding.url ?? options.host) : options.host;
    candidates.push({
      ruleId: finding.ruleId,
      severity: finding.severity,
      scope,
      scopeRef,
      titleRu: findingTitle(finding),
      affected: finding.url ? [finding.url] : [],
      ...(rule ? { impact: rule.impact, effort: rule.effort } : {}),
    });
  }

  return candidates;
}

/** Готовые задачи TO DO из находок, отсортированные по приоритету. */
export function buildFindingsTodo(
  findings: readonly FindingInput[],
  options: FindingsTodoOptions,
): TodoTaskDraft[] {
  return aggregateTodoTasks(todoCandidatesFromFindings(findings, options), {
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}
