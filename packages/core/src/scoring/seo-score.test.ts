// <anchor7 module="core.scoring.seo_score_test" layer="domain" domain="seo" classifiers="LAYER-DOMAIN, DOMAIN-SEO" summary="Check noindex findings from HTML and the resulting default critical penalty.">
//   <invariant id="INV-SEO-002" requirement="SPEC-SEO-002" checks="EXP-SEO-002" proof="log" logs="seo.noindex.ok">EXP-SEO-002 checks the critical finding and its page URL against indexable controls.</invariant>
// </anchor7>
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeSeoScore } from "./seo-score";
import { RULES, RULES_BY_ID } from "../rules/index";
import { extractPageFacts } from "../helpers/page";
import type { RuleFinding } from "../helpers/rule-finding";

// Keep both evidence writes in this sequential suite so they share one log writer.
function recordProof(id: "001" | "002", anchor: string, proof: Record<string, unknown>) {
  const root = process.env.ANCHOR7_ROOT;
  const run = process.env.ANCHOR7_RUN_ID;
  if (!root || !run || !process.env.ANCHOR7_LOG) return;
  const python = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  execFileSync(join(root, ".venv", python), [
    "-m", "anchor7", "evidence", "append", "--expectation", `EXP-SEO-${id}`,
    "--anchor", anchor, "--run-id", run, "--status", "pass",
    "--invariant", `INV-SEO-${id}`, "--layer", "domain", "--domain", "seo",
    "--proof", JSON.stringify(proof),
  ], { cwd: root });
}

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

    recordProof("001", "packages/core/src/scoring/seo-score.ts#computeSeoScore", {
      event: "seo.score.cap.ok", score: result.value, ...result.breakdown.entries[0],
    });
  });

  it("reports a critical noindex finding only on the blocked page", () => {
    const rule = RULES_BY_ID.get("noindex_present")!;
    const evaluate = (path: string, head: string) => rule.evaluate(
      extractPageFacts(`<html><head>${head}</head></html>`, `https://example.org/${path}`),
      { crawlablePages: 3, thresholds: { titleMaxPx: 580, titleMinPx: 200, descriptionMaxPx: 990, descriptionMinPx: 400 } },
    );
    const blocked = evaluate("blocked", '<meta name="robots" content="NOINDEX, follow">');
    const indexed = evaluate("indexed", '<meta name="robots" content="index, follow">');
    const absent = evaluate("absent", "");
    const lookalike = evaluate("lookalike", '<meta name="robots" content="x-noindex-test, follow">');
    expect(lookalike).toHaveLength(0);
    const score = computeSeoScore({ crawlablePages: 1, findings: lookalike, rules: RULES });
    expect(score.value).toBe(100);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.ruleId).toBe("noindex_present");
    expect(blocked[0]!.severity).toBe("critical");
    expect(blocked[0]!.url).toBe("https://example.org/blocked");
    expect(indexed).toHaveLength(0);
    expect(absent).toHaveLength(0);
    recordProof("002", "packages/core/src/rules/noindex-present.ts#noindexPresent", {
      event: "seo.noindex.ok", count: blocked.length, ruleId: blocked[0]!.ruleId,
      lookalike: lookalike.length, lookalikeScore: score.value,
      severity: blocked[0]!.severity, url: blocked[0]!.url, indexed: indexed.length, absent: absent.length,
    });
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
