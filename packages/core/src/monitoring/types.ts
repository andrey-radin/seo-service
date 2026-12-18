import type { Severity } from "@seo/shared";

/** Serializable facts needed for incremental crawl/audit comparison. */
export interface AuditSnapshot {
  readonly capturedAt: string;
  readonly pages: readonly MonitoringPage[];
  readonly findings: readonly MonitoringFinding[];
  /** Omitted means sitemap data was not collected; [] means it was collected and empty. */
  readonly sitemapUrls?: readonly string[];
}

export interface MonitoringPage {
  readonly url: string;
  /** Omitted means unknown. Explicit null means observed but absent. */
  readonly status?: number | null;
  readonly title?: string | null;
  readonly canonical?: string | null;
  readonly noindex?: boolean | null;
}

export interface MonitoringFinding {
  /** Stable across runs, for example `${ruleId}:${url ?? "site"}`. */
  readonly key: string;
  readonly ruleId: string;
  readonly url: string | null;
  readonly severity: Severity;
  readonly message?: string;
  /** Explicit audit attribution; the diff does not guess root causes. */
  readonly rootCause?: string;
}

export interface FindingSeverityChange {
  readonly key: string;
  readonly from: MonitoringFinding;
  readonly to: MonitoringFinding;
}

export type PageField = "status" | "title" | "canonical" | "noindex";
export type PageFieldValue = string | number | boolean | null;

export interface PageFieldChange {
  readonly field: PageField;
  readonly from: PageFieldValue;
  readonly to: PageFieldValue;
}

export interface ChangedPage {
  readonly url: string;
  readonly changes: readonly PageFieldChange[];
}

export interface SitemapDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface RootCauseAlert {
  readonly rootCause: string;
  readonly severity: Severity;
  readonly findingKeys: readonly string[];
  readonly newFindingKeys: readonly string[];
  readonly worsenedFindingKeys: readonly string[];
  readonly urls: readonly string[];
}

export interface AuditSnapshotBaseline {
  readonly kind: "baseline";
  readonly snapshot: AuditSnapshot;
}

export interface AuditSnapshotComparison {
  readonly kind: "comparison";
  readonly previousCapturedAt: string;
  readonly currentCapturedAt: string;
  readonly findings: {
    readonly new: readonly MonitoringFinding[];
    readonly resolved: readonly MonitoringFinding[];
    readonly worsened: readonly FindingSeverityChange[];
    readonly improved: readonly FindingSeverityChange[];
    readonly unchanged: readonly MonitoringFinding[];
  };
  readonly changedPages: readonly ChangedPage[];
  readonly sitemap: SitemapDiff | null;
  readonly rootCauseAlerts: readonly RootCauseAlert[];
}

export type AuditSnapshotDiff = AuditSnapshotBaseline | AuditSnapshotComparison;
