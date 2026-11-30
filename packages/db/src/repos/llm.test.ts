import { describe, expect, it } from "vitest";
import { factsOf, mergeCatalogFacts, type LlmModelRow } from "./llm";

function row(overrides: Partial<LlmModelRow> = {}): LlmModelRow {
  return {
    id: "model-a",
    displayName: "Model A",
    apiFamily: "openai",
    contextWindow: 128_000,
    capabilities: { json: true },
    pricing: { input: 1 },
    billing: "go_included",
    goMonthlyLimit: 100,
    availableVia: "both",
    enabled: true,
    health: "ok",
    syncedAt: new Date("2026-11-20T00:00:00.000Z"),
    ...overrides,
  };
}

describe("model catalog", () => {
  it("keeps known model metadata and provider order, without collecting privacy facts", () => {
    const merged = mergeCatalogFacts([row(), row({ id: "old" })], [{ id: "model-a" }, { id: "new" }]);
    expect(merged).toMatchObject([
      { id: "model-a", displayName: "Model A", contextWindow: 128_000 },
      { id: "new", displayName: "new" },
    ]);
    for (const model of merged) {
      expect(model).not.toHaveProperty("trainsOnData");
      expect(model).not.toHaveProperty("retentionDays");
      expect(model).not.toHaveProperty("regionRestrictions");
    }
  });

  it("uses availability only when selecting models", () => {
    expect(factsOf(row({ id: "m", enabled: false, health: "missing" }))).toEqual({
      id: "m", enabled: false, health: "missing",
    });
  });
});
