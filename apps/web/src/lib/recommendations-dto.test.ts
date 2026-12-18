import { describe, expect, it } from "vitest";
import { recommendationView, type RecommendationRow } from "./recommendations-dto";

const NOW = new Date("2026-11-28T12:00:00.000Z");

function row(): RecommendationRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    projectId: "33333333-3333-4333-8333-333333333333",
    itemId: "44444444-4444-4444-8444-444444444444",
    type: "refresh_candidate",
    priority: 2,
    title: "Проверить live-версию",
    rationale: "Версия опубликована давно.",
    status: "open",
    expiresAt: new Date("2026-12-10T12:00:00.000Z"),
    createdAt: NOW,
    updatedAt: NOW,
    evidenceRefs: ["publication:secret-ref"],
    data: { credentialId: "must-not-leak", rawPayload: "must-not-leak" },
  };
}

describe("recommendationView", () => {
  it("serializes only public recommendation fields", () => {
    expect(recommendationView(row())).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      itemId: "44444444-4444-4444-8444-444444444444",
      type: "refresh_candidate",
      priority: 2,
      title: "Проверить live-версию",
      rationale: "Версия опубликована давно.",
      status: "open",
      expiresAt: "2026-12-10T12:00:00.000Z",
      createdAt: "2026-11-28T12:00:00.000Z",
    });
  });
});
