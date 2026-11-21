import { describe, expect, it } from "vitest";
import { factsOf, mergeCatalogFacts, policyConfigOf, type LlmModelRow } from "./llm";

/**
 * §9.1: слияние каталога провайдера с курируемыми фактами.
 *
 * Провайдер отдаёт только id — факты приватности он не сообщает. Тест держит
 * главное обещание: известные факты не теряются при синхронизации, а новая
 * модель приходит консервативной, а не «наверное, безопасной».
 */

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
    retentionDays: 0,
    trainsOnData: false,
    regionRestrictions: [],
    availableVia: "both",
    enabled: true,
    health: "ok",
    syncedAt: new Date("2026-11-20T00:00:00.000Z"),
    ...overrides,
  };
}

describe("mergeCatalogFacts", () => {
  it("известная модель сохраняет курируемые факты", () => {
    const merged = mergeCatalogFacts(
      [row({ trainsOnData: false, retentionDays: 0, billing: "go_included", availableVia: "both" })],
      [{ id: "model-a", displayName: "Model A (provider)" }],
    );
    expect(merged[0]).toMatchObject({
      id: "model-a",
      trainsOnData: false,
      retentionDays: 0,
      billing: "go_included",
      availableVia: "both",
      contextWindow: 128_000,
      // Имя остаётся курируемым: провайдер может отдавать технический id.
      displayName: "Model A",
    });
  });

  it("новая модель получает консервативный дефолт", () => {
    const merged = mergeCatalogFacts([], [{ id: "new-model" }]);
    expect(merged[0]).toMatchObject({
      id: "new-model",
      displayName: "new-model",
      trainsOnData: true,
      retentionDays: null,
      billing: "balance",
      availableVia: "api",
      regionRestrictions: [],
    });
  });

  it("новая модель без displayName не получает пустое имя", () => {
    expect(mergeCatalogFacts([], [{ id: "x" }])[0]?.displayName).toBe("x");
  });

  it("порядок и состав берутся от провайдера, лишние известные отбрасываются", () => {
    const merged = mergeCatalogFacts(
      [row({ id: "old" }), row({ id: "keep" })],
      [{ id: "keep" }, { id: "fresh" }],
    );
    expect(merged.map((model) => model.id)).toEqual(["keep", "fresh"]);
  });

  it("пустой ответ провайдера даёт пустой список, а не старый каталог", () => {
    expect(mergeCatalogFacts([row()], [])).toEqual([]);
  });
});

describe("factsOf / policyConfigOf", () => {
  it("factsOf отдаёт ровно факты, без служебных полей", () => {
    const facts = factsOf(row({ id: "m", trainsOnData: true, retentionDays: 30 }));
    expect(facts).toEqual({
      id: "m",
      trainsOnData: true,
      retentionDays: 30,
      regionRestrictions: [],
      billing: "go_included",
      availableVia: "both",
      enabled: true,
      health: "ok",
    });
  });

  it("policyConfigOf переносит режим и послабления", () => {
    expect(
      policyConfigOf({
        mode: "relaxed",
        perModelOverrides: { m: { allowTrainsOnData: true } },
        version: 3,
      }),
    ).toEqual({ mode: "relaxed", perModelOverrides: { m: { allowTrainsOnData: true } } });
  });
});
