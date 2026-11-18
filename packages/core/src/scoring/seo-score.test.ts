import { describe, expect, it } from "vitest";
import { computeSeoScore } from "./seo-score";
import { RULES } from "../rules/index";
import type { RuleFinding } from "../helpers/rule-finding";

function finding(ruleId: string, severity: RuleFinding["severity"], url: string): RuleFinding {
  return { ruleId, severity, url, message: "test", data: {} };
}

describe("SEO score (§17.17)", () => {
  it("returns 100 when there are no findings", () => {
    const result = computeSeoScore({ crawlablePages: 10, findings: [], rules: RULES });
    expect(result.value).toBe(100);
    expect(result.breakdown.totalPenalty).toBe(0);
  });

  it("applies penalty = w × min(1, coverage / target)", () => {
    const findings = [
      finding("title_missing", "critical", "https://a.ru/1"),
      finding("title_missing", "critical", "https://a.ru/2"),
      finding("h1_multiple", "warning", "https://a.ru/1"),
    ];
    const result = computeSeoScore({ crawlablePages: 10, findings, rules: RULES });
    // title_missing: coverage 0.2 / target 0.1 → cap 1 → 30
    // h1_multiple:  coverage 0.1 / target 0.1 → 10
    expect(result.breakdown.totalPenalty).toBe(40);
    expect(result.value).toBe(60);
    const titleEntry = result.breakdown.entries.find((entry) => entry.ruleId === "title_missing")!;
    expect(titleEntry.penalty).toBe(30);
    expect(titleEntry.coverage).toBe(0.2);
  });

  it("caps the penalty at the severity weight when coverage is high", () => {
    const findings = Array.from({ length: 10 }, (_, index) =>
      finding("noindex_present", "critical", `https://a.ru/${index}`),
    );
    const result = computeSeoScore({ crawlablePages: 10, findings, rules: RULES });
    expect(result.breakdown.entries[0]!.penalty).toBe(30);
    expect(result.value).toBe(70);
  });

  it("ignores findings for rules missing from the registry", () => {
    const result = computeSeoScore({
      crawlablePages: 10,
      findings: [finding("non_existent_rule", "critical", "https://a.ru/1")],
      rules: RULES,
    });
    expect(result.value).toBe(100);
  });

  it("never goes below zero", () => {
    const findings = RULES.flatMap((rule) =>
      Array.from({ length: 10 }, (_, index) =>
        finding(rule.id, rule.severity, `https://a.ru/${index}`),
      ),
    );
    const result = computeSeoScore({ crawlablePages: 1, findings, rules: RULES });
    expect(result.value).toBe(0);
  });

  it("supports per-rule target overrides", () => {
    const result = computeSeoScore({
      crawlablePages: 10,
      findings: [finding("title_missing", "critical", "https://a.ru/1")],
      rules: RULES,
      config: { targetCoverageByRule: { title_missing: 0.5 } },
    });
    expect(result.breakdown.totalPenalty).toBeCloseTo(6, 2);
  });
});
