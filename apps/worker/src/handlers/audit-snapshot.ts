import type { AuditSnapshot, MonitoringFinding, MonitoringPage } from "@seo/core";
import type { Severity } from "@seo/shared";

export interface AuditSnapshotPage {
  url: string;
  status: number | null;
  meta: Record<string, unknown>;
}

export interface AuditSnapshotFinding {
  id: string;
  ruleId: string;
  severity: string;
  url: string | null;
  data: Record<string, unknown>;
}

function severity(value: string): Severity {
  return value === "critical" || value === "warning" ? value : "info";
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function buildAuditSnapshot(input: {
  capturedAt: string;
  pages: readonly AuditSnapshotPage[];
  findings: readonly AuditSnapshotFinding[];
  sitemapUrls?: readonly string[];
}): AuditSnapshot {
  const pages: MonitoringPage[] = input.pages.map((page) => {
    const robots = text(page.meta.metaRobots);
    return {
      url: page.url,
      status: page.status,
      title: text(page.meta.title),
      canonical: text(page.meta.canonical),
      noindex: robots === null ? null : robots.split(/[\s,]+/u).some((token) => token.toLowerCase() === "noindex"),
    };
  });
  const findings: MonitoringFinding[] = input.findings.map((finding) => ({
    key: `${finding.ruleId}:${finding.url ?? "site"}`,
    ruleId: finding.ruleId,
    url: finding.url,
    severity: severity(finding.severity),
    ...(typeof finding.data.message === "string" ? { message: finding.data.message } : {}),
    rootCause: finding.ruleId,
  }));
  return {
    capturedAt: input.capturedAt,
    pages,
    findings,
    ...(input.sitemapUrls === undefined ? {} : { sitemapUrls: [...new Set(input.sitemapUrls)] }),
  };
}
