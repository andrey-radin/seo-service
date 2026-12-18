import type { AuditSnapshot, MonitoringFinding, MonitoringPage } from "@seo/core";

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function page(value: unknown): MonitoringPage | null {
  if (!record(value) || typeof value.url !== "string") return null;
  if (value.status !== undefined && value.status !== null && typeof value.status !== "number") return null;
  if (value.title !== undefined && !nullableText(value.title)) return null;
  if (value.canonical !== undefined && !nullableText(value.canonical)) return null;
  if (value.noindex !== undefined && value.noindex !== null && typeof value.noindex !== "boolean") return null;
  return {
    url: value.url,
    ...(value.status === undefined ? {} : { status: value.status as number | null }),
    ...(value.title === undefined ? {} : { title: value.title as string | null }),
    ...(value.canonical === undefined ? {} : { canonical: value.canonical as string | null }),
    ...(value.noindex === undefined ? {} : { noindex: value.noindex as boolean | null }),
  };
}

function finding(value: unknown): MonitoringFinding | null {
  if (!record(value) || typeof value.key !== "string" || typeof value.ruleId !== "string"
    || !(value.url === null || typeof value.url === "string")
    || !(value.severity === "info" || value.severity === "warning" || value.severity === "critical")) return null;
  return {
    key: value.key,
    ruleId: value.ruleId,
    url: value.url,
    severity: value.severity,
    ...(typeof value.message === "string" ? { message: value.message } : {}),
    ...(typeof value.rootCause === "string" ? { rootCause: value.rootCause } : {}),
  };
}

export function parseAuditSnapshot(value: unknown): AuditSnapshot | null {
  if (!record(value) || typeof value.capturedAt !== "string" || Number.isNaN(Date.parse(value.capturedAt))
    || !Array.isArray(value.pages) || !Array.isArray(value.findings)) return null;
  const pages = value.pages.map(page);
  const findings = value.findings.map(finding);
  if (pages.some((entry) => entry === null) || findings.some((entry) => entry === null)) return null;
  if (value.sitemapUrls !== undefined && (!Array.isArray(value.sitemapUrls)
    || value.sitemapUrls.some((entry) => typeof entry !== "string"))) return null;
  return {
    capturedAt: value.capturedAt,
    pages: pages as MonitoringPage[],
    findings: findings as MonitoringFinding[],
    ...(value.sitemapUrls === undefined ? {} : { sitemapUrls: value.sitemapUrls as string[] }),
  };
}
