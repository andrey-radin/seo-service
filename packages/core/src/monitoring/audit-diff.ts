import type { Severity } from "@seo/shared";
import type {
  AuditSnapshot,
  AuditSnapshotComparison,
  AuditSnapshotDiff,
  ChangedPage,
  FindingSeverityChange,
  MonitoringFinding,
  MonitoringPage,
  PageField,
  PageFieldChange,
  RootCauseAlert,
  SitemapDiff,
} from "./types";

const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  info: 0,
  warning: 1,
  critical: 2,
};
const PAGE_FIELDS: readonly PageField[] = ["status", "title", "canonical", "noindex"];

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function findingSignature(finding: MonitoringFinding): string {
  return [finding.ruleId, finding.url ?? "", finding.severity, finding.message ?? "", finding.rootCause ?? ""].join("\u0000");
}

function indexFindings(snapshot: AuditSnapshot): Map<string, MonitoringFinding> {
  const ordered = snapshot.findings
    .map((finding) => ({ ...finding }))
    .sort((left, right) => compareText(left.key, right.key) || compareText(findingSignature(left), findingSignature(right)));
  const indexed = new Map<string, MonitoringFinding>();
  for (const finding of ordered) indexed.set(finding.key, finding);
  return indexed;
}

function indexPages(snapshot: AuditSnapshot): Map<string, MonitoringPage> {
  const ordered = [...snapshot.pages].sort((left, right) => {
    const leftSignature = PAGE_FIELDS.map((field) => String(left[field] ?? "<unknown>")).join("\u0000");
    const rightSignature = PAGE_FIELDS.map((field) => String(right[field] ?? "<unknown>")).join("\u0000");
    return compareText(left.url, right.url) || compareText(leftSignature, rightSignature);
  });
  const indexed = new Map<string, MonitoringPage>();
  for (const page of ordered) indexed.set(page.url, page);
  return indexed;
}

function diffPages(previous: AuditSnapshot, current: AuditSnapshot): ChangedPage[] {
  const before = indexPages(previous);
  const after = indexPages(current);
  const changed: ChangedPage[] = [];
  const urls = sortedUnique([...before.keys()].filter((url) => after.has(url)));

  for (const url of urls) {
    const oldPage = before.get(url)!;
    const newPage = after.get(url)!;
    const changes: PageFieldChange[] = [];
    for (const field of PAGE_FIELDS) {
      const from = oldPage[field];
      const to = newPage[field];
      if (from === undefined || to === undefined || Object.is(from, to)) continue;
      changes.push({ field, from, to });
    }
    if (changes.length > 0) changed.push({ url, changes });
  }
  return changed;
}

function diffSitemap(previous: AuditSnapshot, current: AuditSnapshot): SitemapDiff | null {
  if (previous.sitemapUrls === undefined || current.sitemapUrls === undefined) return null;
  const before = new Set(previous.sitemapUrls);
  const after = new Set(current.sitemapUrls);
  return {
    added: sortedUnique(current.sitemapUrls.filter((url) => !before.has(url))),
    removed: sortedUnique(previous.sitemapUrls.filter((url) => !after.has(url))),
  };
}

function groupRootCauseAlerts(
  newFindings: readonly MonitoringFinding[],
  worsened: AuditSnapshotComparison["findings"]["worsened"],
): RootCauseAlert[] {
  interface Group {
    severity: Severity;
    findingKeys: Set<string>;
    newFindingKeys: Set<string>;
    worsenedFindingKeys: Set<string>;
    urls: Set<string>;
  }
  const groups = new Map<string, Group>();
  const add = (finding: MonitoringFinding, kind: "new" | "worsened"): void => {
    const rootCause = finding.rootCause?.trim();
    if (!rootCause) return;
    const group = groups.get(rootCause) ?? {
      severity: "info" as Severity,
      findingKeys: new Set<string>(),
      newFindingKeys: new Set<string>(),
      worsenedFindingKeys: new Set<string>(),
      urls: new Set<string>(),
    };
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[group.severity]) group.severity = finding.severity;
    group.findingKeys.add(finding.key);
    if (kind === "new") group.newFindingKeys.add(finding.key);
    else group.worsenedFindingKeys.add(finding.key);
    if (finding.url) group.urls.add(finding.url);
    groups.set(rootCause, group);
  };

  newFindings.forEach((finding) => add(finding, "new"));
  worsened.forEach((change) => add(change.to, "worsened"));

  return [...groups.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([rootCause, group]) => ({
      rootCause,
      severity: group.severity,
      findingKeys: sortedUnique([...group.findingKeys]),
      newFindingKeys: sortedUnique([...group.newFindingKeys]),
      worsenedFindingKeys: sortedUnique([...group.worsenedFindingKeys]),
      urls: sortedUnique([...group.urls]),
    }));
}

/** Pure comparison: no clock, I/O, scoring defaults or inferred missing values. */
export function diffAuditSnapshots(previous: AuditSnapshot | null, current: AuditSnapshot): AuditSnapshotDiff {
  if (previous === null) return { kind: "baseline", snapshot: current };

  const before = indexFindings(previous);
  const after = indexFindings(current);
  const newFindings: MonitoringFinding[] = [];
  const resolved: MonitoringFinding[] = [];
  const worsened: FindingSeverityChange[] = [];
  const improved: FindingSeverityChange[] = [];
  const unchanged: MonitoringFinding[] = [];

  for (const [key, finding] of after) {
    const oldFinding = before.get(key);
    if (!oldFinding) {
      newFindings.push(finding);
      continue;
    }
    const oldRank = SEVERITY_RANK[oldFinding.severity];
    const newRank = SEVERITY_RANK[finding.severity];
    if (newRank > oldRank) worsened.push({ key, from: oldFinding, to: finding });
    else if (newRank < oldRank) improved.push({ key, from: oldFinding, to: finding });
    else unchanged.push(finding);
  }
  for (const [key, finding] of before) {
    if (!after.has(key)) resolved.push(finding);
  }

  return {
    kind: "comparison",
    previousCapturedAt: previous.capturedAt,
    currentCapturedAt: current.capturedAt,
    findings: { new: newFindings, resolved, worsened, improved, unchanged },
    changedPages: diffPages(previous, current),
    sitemap: diffSitemap(previous, current),
    rootCauseAlerts: groupRootCauseAlerts(newFindings, worsened),
  };
}
