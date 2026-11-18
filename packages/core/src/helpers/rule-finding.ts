import type { PageFacts } from "./page";

/**
 * Общий конструктор finding для правил. Живёт в helpers, чтобы правила
 * импортировали ТОЛЬКО helpers (CI-gate §17.22, п.5).
 */

export interface RuleFinding {
  ruleId: string;
  severity: "info" | "warning" | "critical";
  url: string;
  message: string;
  data: Record<string, unknown>;
}

export function finding(
  rule: { id: string; severity: "info" | "warning" | "critical" },
  page: PageFacts,
  message: string,
  data: Record<string, unknown> = {},
): RuleFinding {
  return { ruleId: rule.id, severity: rule.severity, url: page.url, message, data };
}
