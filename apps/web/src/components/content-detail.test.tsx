// @vitest-environment jsdom
import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared/contracts/content";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContentDetailView } from "../lib/content-view";
import ContentDetail from "./content-detail";
import { FeedbackProvider } from "./ui/feedback";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function blockedDetail(): ContentDetailView {
  return {
    item: {
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "22222222-2222-4222-8222-222222222222",
      slug: "statya",
      title: null,
      geoScore: null,
      primaryUrl: null,
      language: "ru",
      status: "blocked",
      revision: 1,
      draftVersionId: null,
      liveVersionId: null,
      updatedAt: "2026-11-27T00:00:00.000Z",
    },
    versions: [],
    gates: REQUIRED_BLOCKING_GATE_IDS.map((gateId) => ({
      id: `gate-${gateId}`,
      versionId: "version",
      gateId,
      status: gateId === "facts_evidence" ? "warn" : "pass",
      blocking: false,
      details: {},
      evidenceRefs: [],
    })),
    sources: [],
    reviews: [],
    publications: [],
    targets: [],
    credentials: [],
  };
}

function reviewDetail(factsEvidenceStatus: "pass" | "warn" = "pass"): ContentDetailView {
  const detail = blockedDetail();
  detail.item.status = "review";
  detail.item.draftVersionId = "version";
  detail.versions = [{
    id: "version",
    versionNo: 1,
    stage: "fact_checked",
    content: {},
    metadata: {},
    contentHash: "a".repeat(64),
    schemaVersion: "content-article.v1",
    runId: null,
    createdAt: "2026-11-27T00:00:00.000Z",
  }];
  detail.gates = detail.gates.map((gate) => gate.gateId === "facts_evidence"
    ? { ...gate, status: factsEvidenceStatus }
    : gate);
  return detail;
}

async function renderDetail(detail: ContentDetailView): Promise<void> {
  await act(async () => {
    root.render(createElement(FeedbackProvider, null, createElement(ContentDetail, {
      projectId: detail.item.projectId,
      initialDetail: detail,
      currentUserId: "33333333-3333-4333-8333-333333333333",
    })));
  });
}

function approveButton(): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((entry) => entry.textContent === "Утвердить точную версию");
  if (!button) throw new Error("Missing content approval button");
  return button;
}

describe("content detail gate diagnostics", () => {
  it("treats a required non-blocking non-pass gate as mandatory in badges and blockers", async () => {
    await renderDetail(blockedDetail());

    expect(container.textContent).toContain("Блокирующие проверки: facts_evidence (warn).");
    const factsGate = Array.from(container.querySelectorAll("li"))
      .find((entry) => entry.textContent?.includes("facts_evidence"));
    expect(factsGate?.textContent).toContain("warn · обязательный");
  });

  it("blocks approval for a required non-blocking non-pass gate on a reviewable version", async () => {
    await renderDetail(reviewDetail("warn"));

    expect(approveButton().disabled).toBe(true);
    expect(container.textContent).toContain("Утверждение заблокировано: все обязательные gates должны присутствовать и иметь статус pass.");

    await renderDetail(reviewDetail("pass"));

    expect(approveButton().disabled).toBe(false);
    expect(container.textContent).not.toContain("Утверждение заблокировано:");
  });
});
