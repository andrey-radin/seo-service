import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared/contracts/content";
import { describe, expect, it } from "vitest";
import {
  contentStatusClass,
  eligibleRollbackVersions,
  gatesReadyForApproval,
  isBlockingContentGate,
  type ContentDetailView,
  type ContentGateView,
} from "./content-view";

function gates(status = "pass", blocking = true): ContentGateView[] {
  return REQUIRED_BLOCKING_GATE_IDS.map((gateId) => ({
    id: gateId,
    versionId: "version",
    gateId,
    status,
    blocking,
    details: {},
    evidenceRefs: [],
  }));
}

function detail(): ContentDetailView {
  return {
    item: {
      id: "item", projectId: "project", slug: "statya", title: null, geoScore: null, primaryUrl: null, language: "ru",
      status: "published", revision: 1, draftVersionId: "live", liveVersionId: "live", updatedAt: "2026-11-26T00:00:00.000Z",
    },
    versions: [
      { id: "live", versionNo: 3, stage: "fact_checked", content: {}, metadata: {}, contentHash: "hash", schemaVersion: "content-article.v1", runId: null, createdAt: "2026-11-26T00:00:00.000Z" },
      { id: "verified", versionNo: 2, stage: "fact_checked", content: {}, metadata: {}, contentHash: "hash", schemaVersion: "content-article.v1", runId: null, createdAt: "2026-11-25T00:00:00.000Z" },
      { id: "unverified", versionNo: 1, stage: "fact_checked", content: {}, metadata: {}, contentHash: "hash", schemaVersion: "content-article.v1", runId: null, createdAt: "2026-11-24T00:00:00.000Z" },
    ],
    gates: gates(),
    sources: [],
    reviews: [],
    publications: [
      { id: "publication", targetId: "target", versionId: "verified", operation: "publish", status: "published", prUrl: null, liveVerifiedAt: "2026-11-25T00:00:00.000Z", error: null, createdAt: "2026-11-25T00:00:00.000Z" },
      { id: "other-target", targetId: "other", versionId: "unverified", operation: "publish", status: "published", prUrl: null, liveVerifiedAt: "2026-11-24T00:00:00.000Z", error: null, createdAt: "2026-11-24T00:00:00.000Z" },
    ],
    targets: [],
    credentials: [],
  };
}

const NON_PASS_STATUSES = ["warn", "skip", "fail", "error"] as const;

describe("content view state helpers", () => {
  it("accepts a complete passing gate set", () => {
    expect(gatesReadyForApproval(gates())).toBe(true);
  });

  it.each(REQUIRED_BLOCKING_GATE_IDS)("requires the canonical %s gate to be present", (missingGateId) => {
    expect(gatesReadyForApproval(gates("pass", false).filter((gate) => gate.gateId !== missingGateId))).toBe(false);
  });

  it.each(REQUIRED_BLOCKING_GATE_IDS.flatMap((gateId) =>
    NON_PASS_STATUSES.map((status) => ({ gateId, status })),
  ))("rejects required $gateId with $status even when persisted as non-blocking", ({ gateId, status }) => {
    const candidate = gates("pass", false).map((gate) => gate.gateId === gateId ? { ...gate, status } : gate);
    expect(gatesReadyForApproval(candidate)).toBe(false);
  });

  it("accepts required gates that pass when persisted as non-blocking", () => {
    expect(gatesReadyForApproval(gates("pass", false))).toBe(true);
  });

  it.each(NON_PASS_STATUSES)("rejects a different blocking gate with %s status", (status) => {
    const withBlockingFailure: ContentGateView[] = [
      ...gates("pass", false),
      {
        id: "other-gate",
        versionId: "version",
        gateId: "readability",
        status,
        blocking: true,
        details: {},
        evidenceRefs: [],
      },
    ];
    expect(gatesReadyForApproval(withBlockingFailure)).toBe(false);
  });

  it("uses the effective mandatory policy for diagnostics", () => {
    for (const gateId of REQUIRED_BLOCKING_GATE_IDS) {
      expect(isBlockingContentGate({ gateId, blocking: false })).toBe(true);
      expect(isBlockingContentGate({ gateId, blocking: true })).toBe(true);
    }
    expect(isBlockingContentGate({ gateId: "readability", blocking: false })).toBe(false);
    expect(isBlockingContentGate({ gateId: "readability", blocking: true })).toBe(true);
  });

  it("offers only non-live fact-checked versions verified on the selected target", () => {
    expect(eligibleRollbackVersions(detail(), "target").map((version) => version.id)).toEqual(["verified"]);
    expect(eligibleRollbackVersions(detail(), "other").map((version) => version.id)).toEqual(["unverified"]);
    expect(eligibleRollbackVersions(detail(), "")).toEqual([]);
  });

  it("uses distinct honest badge styles for published and failed states", () => {
    expect(contentStatusClass("published")).toContain("emerald");
    expect(contentStatusClass("failed")).toContain("red");
    expect(contentStatusClass("publishing")).toContain("blue");
    expect(contentStatusClass("review")).toContain("amber");
  });
});
