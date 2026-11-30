import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  growthAdvice,
  growthAdviceInputSchema,
  imageCover,
  imageCoverInputSchema,
  nearDuplicateAudit,
  nearDuplicateAuditInputSchema,
} from "./t-growth";
import { ToolInputError, type ToolBuildContext } from "./types";

const PROJECT_ID = randomUUID();
const CTX: ToolBuildContext = { projectId: PROJECT_ID, method: "cloud", region: "213" };

function units(tool: typeof nearDuplicateAudit, input: unknown, ctx: ToolBuildContext = CTX) {
  return tool.buildUnits(tool.schema.parse(input), ctx);
}

describe("deterministic growth tool cards", () => {
  it("builds one service-lane unit per tool with zero credits and no provider estimate", () => {
    const inputs = [
      [nearDuplicateAudit, { projectId: PROJECT_ID }],
      [imageCover, { projectId: PROJECT_ID, itemId: randomUUID(), versionId: randomUUID(), title: "Обложка" }],
      [growthAdvice, { projectId: PROJECT_ID }],
    ] as const;
    for (const [tool, input] of inputs) {
      const drafts = units(tool as typeof nearDuplicateAudit, input);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        kind: tool.id,
        payload: tool.schema.parse(input),
        laneContext: {},
        costEstimate: 0,
      });
      expect(drafts[0]?.costUsdEstimate).toBeUndefined();
    }
  });

  it("requires the payload project to match the run project", () => {
    for (const [tool, input] of [
      [nearDuplicateAudit, { projectId: PROJECT_ID }],
      [imageCover, { projectId: PROJECT_ID, itemId: randomUUID(), versionId: randomUUID(), title: "Обложка" }],
      [growthAdvice, { projectId: PROJECT_ID }],
    ] as const) {
      expect(() => units(tool as typeof nearDuplicateAudit, input, { projectId: null })).toThrow(ToolInputError);
      expect(() => units(tool as typeof nearDuplicateAudit, input, { projectId: randomUUID() })).toThrow(ToolInputError);
    }
  });

  it("requires an exact item/version pair for duplicate sources and bounds audit size", () => {
    expect(nearDuplicateAuditInputSchema.safeParse({
      projectId: PROJECT_ID, sourceItemId: randomUUID(),
    }).success).toBe(false);
    expect(nearDuplicateAuditInputSchema.safeParse({
      projectId: PROJECT_ID, sourceVersionId: randomUUID(),
    }).success).toBe(false);
    expect(nearDuplicateAuditInputSchema.parse({ projectId: PROJECT_ID, maxItems: 500 }).maxItems).toBe(500);
    expect(nearDuplicateAuditInputSchema.safeParse({ projectId: PROJECT_ID, maxItems: 501 }).success).toBe(false);
  });

  it("validates cover text and keeps the local 1200x630 contract in the card", () => {
    expect(imageCoverInputSchema.safeParse({
      projectId: PROJECT_ID, itemId: randomUUID(), versionId: randomUUID(), title: " ",
    }).success).toBe(false);
    expect(imageCoverInputSchema.safeParse({
      projectId: PROJECT_ID, itemId: randomUUID(), versionId: randomUUID(), title: "x".repeat(161),
    }).success).toBe(false);
    expect(imageCover.descriptionRu).toContain("1200×630");
    expect(imageCover.descriptionRu).toContain("без внешних провайдеров");
  });

  it("uses bounded evidence/expiry windows and conservative defaults", () => {
    expect(growthAdviceInputSchema.parse({ projectId: PROJECT_ID })).toEqual({
      projectId: PROJECT_ID,
      lookbackDays: 28,
      expiresInDays: 14,
      maxRecommendations: 50,
    });
    expect(growthAdviceInputSchema.safeParse({ projectId: PROJECT_ID, expiresInDays: 0 }).success).toBe(false);
    expect(growthAdviceInputSchema.safeParse({ projectId: PROJECT_ID, lookbackDays: 366 }).success).toBe(false);
    expect(growthAdviceInputSchema.safeParse({ projectId: PROJECT_ID, maxRecommendations: 101 }).success).toBe(false);
  });
});
