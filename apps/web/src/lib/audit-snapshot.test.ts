import { describe, expect, it } from "vitest";
import { parseAuditSnapshot } from "./audit-snapshot";

describe("parseAuditSnapshot", () => {
  it("accepts persisted snapshots and rejects malformed data", () => {
    expect(parseAuditSnapshot({
      capturedAt: "2026-11-29T10:00:00.000Z",
      pages: [{ url: "https://example.test/", status: 200, title: null, noindex: false }],
      findings: [{ key: "rule:site", ruleId: "rule", url: null, severity: "warning", rootCause: "rule" }],
    })).toMatchObject({ capturedAt: "2026-11-29T10:00:00.000Z" });
    expect(parseAuditSnapshot({ capturedAt: "bad", pages: "bad", findings: [] })).toBeNull();
    expect(parseAuditSnapshot(null)).toBeNull();
  });
});
