import { describe, expect, it } from "vitest";
import { buildAuditSnapshot } from "./audit-snapshot";

describe("buildAuditSnapshot", () => {
  it("builds stable finding keys and preserves observed page metadata", () => {
    const snapshot = buildAuditSnapshot({
      capturedAt: "2026-11-29T10:00:00.000Z",
      pages: [{
        url: "https://example.test/a",
        status: 200,
        meta: { title: "Page", canonical: "https://example.test/a", metaRobots: "noindex, follow" },
      }],
      findings: [{
        id: "finding-1", ruleId: "img_alt_missing", severity: "warning",
        url: "https://example.test/a", data: { message: "No alt" },
      }],
    });
    expect(snapshot.pages[0]).toEqual({
      url: "https://example.test/a", status: 200, title: "Page",
      canonical: "https://example.test/a", noindex: true,
    });
    expect(snapshot.findings[0]).toMatchObject({
      key: "img_alt_missing:https://example.test/a",
      rootCause: "img_alt_missing",
      message: "No alt",
    });
    expect(snapshot.sitemapUrls).toBeUndefined();
  });
});
