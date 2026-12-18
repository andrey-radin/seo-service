import { describe, expect, it } from "vitest";
import { buildProjectAuditOverview } from "./project-audit-overview";

describe("buildProjectAuditOverview", () => {
  it("does not present missing audit data as zero findings", () => {
    expect(buildProjectAuditOverview({ hasAudit: false, critical: 0, warning: 0, info: 0 })).toEqual({
      status: "not-run",
      critical: null,
      warning: null,
      info: null,
    });
  });

  it("reports a completed audit with no findings as clean and keeps zero counts", () => {
    expect(buildProjectAuditOverview({ hasAudit: true, critical: 0, warning: 0, info: 0 })).toEqual({
      status: "clean",
      critical: 0,
      warning: 0,
      info: 0,
    });
  });

  it("keeps findings for a completed audit", () => {
    expect(buildProjectAuditOverview({ hasAudit: true, critical: 1, warning: 2, info: 3 })).toEqual({
      status: "findings",
      critical: 1,
      warning: 2,
      info: 3,
    });
  });
});
