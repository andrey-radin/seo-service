import { describe, expect, it } from "vitest";
import { diffAuditSnapshots } from "./audit-diff";
import type { AuditSnapshot, MonitoringFinding } from "./types";

function finding(
  key: string,
  severity: MonitoringFinding["severity"],
  url: string | null,
  rootCause?: string,
): MonitoringFinding {
  return { key, ruleId: key.split(":")[0]!, url, severity, message: `Message ${key}`, rootCause };
}

function snapshot(overrides: Partial<AuditSnapshot> = {}): AuditSnapshot {
  return {
    capturedAt: "2026-11-26T00:00:00.000Z",
    pages: [],
    findings: [],
    sitemapUrls: [],
    ...overrides,
  };
}

function comparison(previous: AuditSnapshot | null, current: AuditSnapshot) {
  const result = diffAuditSnapshots(previous, current);
  if (result.kind !== "comparison") throw new Error("Expected a snapshot comparison");
  return result;
}

describe("diffAuditSnapshots", () => {
  it("returns the first snapshot as a baseline without inventing a comparison", () => {
    const current = snapshot({
      findings: [finding("title_missing:/", "warning", "https://example.test/")],
      pages: [{ url: "https://example.test/", status: 200 }],
      sitemapUrls: ["https://example.test/"],
    });

    expect(diffAuditSnapshots(null, current)).toEqual({ kind: "baseline", snapshot: current });
  });

  it("classifies new, resolved, worsened, improved and unchanged findings", () => {
    const previous = snapshot({
      findings: [
        finding("old_rule:/old", "info", "https://example.test/old"),
        finding("index_rule:/worse", "warning", "https://example.test/worse", "indexation"),
        finding("meta_rule:/better", "critical", "https://example.test/better", "metadata"),
        finding("same_rule:/same", "warning", "https://example.test/same"),
      ],
    });
    const current = snapshot({
      capturedAt: "2026-11-27T00:00:00.000Z",
      findings: [
        finding("new_rule:/new", "critical", "https://example.test/new", "indexation"),
        finding("index_rule:/worse", "critical", "https://example.test/worse", "indexation"),
        finding("meta_rule:/better", "info", "https://example.test/better", "metadata"),
        { ...finding("same_rule:/same", "warning", "https://example.test/same"), message: "Reworded" },
      ],
    });

    const result = comparison(previous, current);

    expect(result.findings.new.map((item) => item.key)).toEqual(["new_rule:/new"]);
    expect(result.findings.resolved.map((item) => item.key)).toEqual(["old_rule:/old"]);
    expect(result.findings.worsened).toEqual([
      {
        key: "index_rule:/worse",
        from: previous.findings[1],
        to: current.findings[1],
      },
    ]);
    expect(result.findings.improved).toEqual([
      {
        key: "meta_rule:/better",
        from: previous.findings[2],
        to: current.findings[2],
      },
    ]);
    expect(result.findings.unchanged.map((item) => item.key)).toEqual(["same_rule:/same"]);
  });

  it("groups only adverse finding changes under their explicit root cause", () => {
    const previous = snapshot({
      findings: [
        finding("a:/one", "warning", "https://example.test/one", " shared-template "),
        finding("b:/two", "info", "https://example.test/two", "recovered"),
      ],
    });
    const current = snapshot({
      findings: [
        finding("c:/three", "critical", "https://example.test/three", "shared-template"),
        finding("a:/one", "critical", "https://example.test/one", "shared-template"),
        finding("b:/two", "info", "https://example.test/two", "recovered"),
        finding("unattributed:/four", "critical", "https://example.test/four"),
      ],
    });

    expect(comparison(previous, current).rootCauseAlerts).toEqual([
      {
        rootCause: "shared-template",
        severity: "critical",
        findingKeys: ["a:/one", "c:/three"],
        newFindingKeys: ["c:/three"],
        worsenedFindingKeys: ["a:/one"],
        urls: ["https://example.test/one", "https://example.test/three"],
      },
    ]);
  });

  it("reports all observed page-field changes and ignores fields absent from either snapshot", () => {
    const previous = snapshot({
      pages: [
        {
          url: "https://example.test/changed",
          status: 200,
          title: "Old title",
          canonical: null,
          noindex: false,
        },
        { url: "https://example.test/unknown", status: 200 },
        { url: "https://example.test/removed", status: 200, title: "Removed" },
      ],
    });
    const current = snapshot({
      pages: [
        {
          url: "https://example.test/changed",
          status: 404,
          title: "New title",
          canonical: "https://example.test/canonical",
          noindex: true,
        },
        { url: "https://example.test/unknown", status: 200, title: "Now observed" },
        { url: "https://example.test/added", status: 200, title: "Added" },
      ],
    });

    expect(comparison(previous, current).changedPages).toEqual([
      {
        url: "https://example.test/changed",
        changes: [
          { field: "status", from: 200, to: 404 },
          { field: "title", from: "Old title", to: "New title" },
          { field: "canonical", from: null, to: "https://example.test/canonical" },
          { field: "noindex", from: false, to: true },
        ],
      },
    ]);
  });

  it("reports sorted unique sitemap additions and removals", () => {
    const previous = snapshot({ sitemapUrls: ["https://example.test/z", "https://example.test/a", "https://example.test/a"] });
    const current = snapshot({ sitemapUrls: ["https://example.test/c", "https://example.test/b", "https://example.test/b"] });

    expect(comparison(previous, current).sitemap).toEqual({
      added: ["https://example.test/b", "https://example.test/c"],
      removed: ["https://example.test/a", "https://example.test/z"],
    });
  });

  it("returns an unknown sitemap diff when either snapshot omitted sitemap URLs", () => {
    const previous: AuditSnapshot = {
      capturedAt: "2026-11-26T00:00:00.000Z",
      pages: [],
      findings: [],
    };
    const current = snapshot({ sitemapUrls: ["https://example.test/"] });

    expect(comparison(previous, current).sitemap).toBeNull();
    expect(comparison(current, previous).sitemap).toBeNull();
  });

  it("is deterministic across input ordering and does not mutate snapshots", () => {
    const previous = snapshot({
      pages: [
        { url: "https://example.test/b", status: 200 },
        { url: "https://example.test/a", status: 200 },
      ],
      findings: [
        finding("z:/", "info", "https://example.test/z"),
        finding("a:/", "warning", "https://example.test/a"),
      ],
      sitemapUrls: ["https://example.test/z", "https://example.test/a"],
    });
    const current = snapshot({
      pages: [
        { url: "https://example.test/b", status: 500 },
        { url: "https://example.test/a", status: 404 },
      ],
      findings: [
        finding("y:/", "critical", "https://example.test/y"),
        finding("b:/", "warning", "https://example.test/b"),
      ],
      sitemapUrls: ["https://example.test/y", "https://example.test/b"],
    });
    const previousBefore = structuredClone(previous);
    const currentBefore = structuredClone(current);
    const reversedPrevious = {
      ...previous,
      pages: [...previous.pages].reverse(),
      findings: [...previous.findings].reverse(),
      sitemapUrls: [...previous.sitemapUrls!].reverse(),
    };
    const reversedCurrent = {
      ...current,
      pages: [...current.pages].reverse(),
      findings: [...current.findings].reverse(),
      sitemapUrls: [...current.sitemapUrls!].reverse(),
    };

    expect(comparison(reversedPrevious, reversedCurrent)).toEqual(comparison(previous, current));
    expect(previous).toEqual(previousBefore);
    expect(current).toEqual(currentBefore);
  });
});
