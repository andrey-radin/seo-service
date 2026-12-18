export function isPageUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || value.includes("\0")) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

type Finding = { ruleId: string; severity: string };
type Audit = {
  page: { status: number | null; meta: Record<string, unknown> } | null;
  findings: readonly Finding[];
};
type RuleState = "found" | "repeated" | "fixed" | "unconfirmed";

function byRule(findings: readonly Finding[]) {
  const rank = ["info", "warning", "critical"];
  const rules = new Map<string, Finding>();
  for (const finding of findings) {
    const known = rules.get(finding.ruleId);
    if (!known || rank.indexOf(finding.severity) > rank.indexOf(known.severity)) {
      rules.set(finding.ruleId, finding);
    }
  }
  return rules;
}

export function comparePageFindings(current?: Audit, previous?: Audit) {
  const rows: (Finding & { state: RuleState })[] = [];
  if (!current) return rows;
  const before = byRule(previous?.findings ?? []);
  const after = byRule(current.findings);
  for (const finding of after.values()) {
    rows.push({ ...finding, state: before.has(finding.ruleId) ? "repeated" : "found" });
  }
  const page = current.page;
  const bytes = page?.meta.bytes;
  const checked = page?.status === 200 && page.meta.truncated === false &&
    typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0
    ? page.meta.checkedRuleIds : null;
  for (const finding of before.values()) {
    if (after.has(finding.ruleId)) continue;
    const verified = Array.isArray(checked) && checked.includes(finding.ruleId);
    rows.push({ ...finding, state: verified ? "fixed" : "unconfirmed" });
  }
  return rows;
}
