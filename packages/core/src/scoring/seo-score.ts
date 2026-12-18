// <anchor7 module="core.scoring.seo_score" layer="domain" domain="seo" classifiers="LAYER-DOMAIN, DOMAIN-SEO" summary="Calculate the SEO score from rule severity and coverage of crawlable pages.">
//   <invariant id="INV-SEO-001" requirement="SPEC-SEO-001" checks="EXP-SEO-001" accepts="computeSeoScore, DEFAULT_SEVERITY_WEIGHTS, SeoScoreConfig, ScoreBreakdownEntry, SeoScoreResult" proof="log" logs="seo.score.cap.ok">EXP-SEO-001 caps the default critical penalty at 30 points even at full coverage.</invariant>
// </anchor7>
import type { Severity } from "@seo/shared";
import type { RuleDefinition, RuleFinding } from "../rules/index";

/**
 * SEO-скор (§17.17):
 *   coverage_r = affected / crawlable
 *   penalty_r  = w_r × min(1, coverage_r / target_r), target_r = 0.10
 *   score      = max(0, round(100 − Σ penalty_r))
 * Веса: critical 30, warning 10, info 2. Скор сопоставим между сайтами за счёт нормировки.
 */

export interface SeoScoreConfig {
  severityWeights?: Record<Severity, number>;
  targetCoverageDefault?: number;
  targetCoverageByRule?: Record<string, number>;
}

export interface ScoreBreakdownEntry {
  ruleId: string;
  severity: Severity;
  affected: number;
  coverage: number;
  targetCoverage: number;
  penalty: number;
  weight: number;
}

export interface SeoScoreResult {
  value: number;
  breakdown: {
    crawlablePages: number;
    entries: ScoreBreakdownEntry[];
    totalPenalty: number;
    severityWeights: Record<Severity, number>;
  };
}

export const DEFAULT_SEVERITY_WEIGHTS: Record<Severity, number> = {
  critical: 30,
  warning: 10,
  info: 2,
};

export function computeSeoScore(input: {
  crawlablePages: number;
  findings: readonly RuleFinding[];
  rules: readonly RuleDefinition[];
  config?: SeoScoreConfig;
}): SeoScoreResult {
  const crawlable = Math.max(1, input.crawlablePages);
  const weights = input.config?.severityWeights ?? DEFAULT_SEVERITY_WEIGHTS;
  const defaultTarget = input.config?.targetCoverageDefault ?? 0.1;
  const perRuleTarget = input.config?.targetCoverageByRule ?? {};

  const affectedByRule = new Map<string, number>();
  for (const finding of input.findings) {
    affectedByRule.set(finding.ruleId, (affectedByRule.get(finding.ruleId) ?? 0) + 1);
  }

  const ruleById = new Map(input.rules.map((rule) => [rule.id, rule]));
  const entries: ScoreBreakdownEntry[] = [];

  for (const [ruleId, affected] of affectedByRule) {
    const rule = ruleById.get(ruleId);
    if (!rule) continue;
    const coverage = Math.min(1, affected / crawlable);
    const target = perRuleTarget[ruleId] ?? defaultTarget;
    const weight = weights[rule.severity];
    const penalty = weight * Math.min(1, coverage / Math.max(target, 0.0001));
    entries.push({
      ruleId,
      severity: rule.severity,
      affected,
      coverage: round4(coverage),
      targetCoverage: target,
      penalty: round2(penalty),
      weight,
    });
  }

  entries.sort((a, b) => b.penalty - a.penalty || a.ruleId.localeCompare(b.ruleId));
  const totalPenalty = round2(entries.reduce((sum, entry) => sum + entry.penalty, 0));
  const value = Math.max(0, Math.round(100 - totalPenalty));

  return {
    value,
    breakdown: {
      crawlablePages: input.crawlablePages,
      entries,
      totalPenalty,
      severityWeights: weights,
    },
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
