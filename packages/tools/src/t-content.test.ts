import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ToolInputError,
  buildToolUnits,
  getTool,
  listTools,
  validateToolInput,
  type PipelinePlan,
  type ToolBuildContext,
} from "./index";

const PROJECT_ID = randomUUID();
const CTX: ToolBuildContext = { projectId: PROJECT_ID, method: "cloud", region: "213" };
const PRODUCE_INPUT = {
  projectId: PROJECT_ID,
  brand: "Пример",
  topic: "Как выбрать котёл для загородного дома",
  slug: "kak-vybrat-kotel",
  semanticCore: ["выбрать котёл", "котёл для дома"],
  sources: [{
    id: "source-1",
    url: "https://example.ru/kotly",
    title: "Виды котлов",
    excerpt: "Газовые и электрические котлы отличаются мощностью и способом монтажа.",
  }],
};

const RELEASE_INPUT = {
  projectId: PROJECT_ID,
  contentId: randomUUID(),
  versionId: randomUUID(),
  targetId: randomUUID(),
};

describe("content tool cards", () => {
  it("registers supported cards and exposes their list metadata", () => {
    for (const id of ["content_plan", "content_produce", "content_refresh", "content_release"]) {
      expect(getTool(id).id).toBe(id);
      expect(listTools().find((tool) => tool.id === id)).toMatchObject({
        id,
        tier: "T2",
        specId: id === "content_release" ? "F-CONTENT-02" : "F-CONTENT-01",
      });
    }
  });

  it("advertises deterministic growth cards with real zero-cost handler units", () => {
    const cases = [
      { id: "near_duplicate_audit", specId: "F-GROWTH-01", input: { projectId: PROJECT_ID } },
      {
        id: "image_cover",
        specId: "F-GROWTH-02",
        input: { projectId: PROJECT_ID, itemId: randomUUID(), versionId: randomUUID(), title: "Обложка" },
      },
      { id: "growth_advice", specId: "F-GROWTH-03", input: { projectId: PROJECT_ID } },
    ] as const;
    for (const entry of cases) {
      expect(getTool(entry.id)).toMatchObject({ id: entry.id, specId: entry.specId, tier: "T2" });
      expect(listTools().find((tool) => tool.id === entry.id)).toMatchObject({
        id: entry.id,
        specId: entry.specId,
        tier: "T2",
      });
      const run = buildToolUnits(entry.id, entry.input, CTX);
      expect(run.units).toHaveLength(1);
      expect(run.units[0]).toMatchObject({ kind: entry.id, costEstimate: 0 });
      expect(run.creditsTotal).toBe(0);
      expect(run.costUsdTotal).toBe(0);
    }
  });

  it("builds the real content_plan handler unit with the full project-scoped input", () => {
    const run = buildToolUnits("content_plan", PRODUCE_INPUT, CTX);
    expect(run.units).toHaveLength(1);
    expect(run.units[0]).toMatchObject({
      kind: "content_plan",
      payload: PRODUCE_INPUT,
      laneContext: {},
      costEstimate: 0,
    });
    expect(run.creditsTotal).toBe(0);
  });

  it("wraps content production in one frozen orchestrator unit and preserves its estimate", () => {
    const run = buildToolUnits("content_produce", PRODUCE_INPUT, CTX);
    const plan = run.units[0]!.payload.plan as PipelinePlan;
    expect(run.units[0]!.kind).toBe("pipeline_orchestrator");
    expect(plan.templateId).toBe("content_produce");
    expect(plan.context.projectId).toBe(PROJECT_ID);
    expect(plan.input).toEqual(buildToolUnits("content_produce", PRODUCE_INPUT, CTX).input);
    expect(plan.steps.map((step) => step.kind)).toEqual([
      "content_plan", "tz_copywriting", "content_brief", "content_draft",
      "content_edit", "content_fact_check", "content_gate",
    ]);
    expect(run.creditsTotal).toBe(22.1);
    expect(run.creditsTotal).toBe(plan.creditsTotal);
    expect(run.units[0]!.costEstimate).toBe(plan.creditsTotal);
    expect(run.costUsdTotal).toBe(plan.costUsdTotal);
  });

  it("rejects a payload project that differs from the run project", () => {
    expect(() => buildToolUnits("content_produce", PRODUCE_INPUT, {
      ...CTX,
      projectId: randomUUID(),
    })).toThrow(ToolInputError);
    expect(() => buildToolUnits("content_produce", PRODUCE_INPUT, {
      projectId: null,
    })).toThrow(ToolInputError);
  });

  it("requires every refresh lineage field at the card schema boundary", () => {
    const valid = {
      ...PRODUCE_INPUT,
      contentId: randomUUID(),
      refreshFromVersionId: randomUUID(),
      refreshReason: "Устаревшие цены",
    };
    expect(validateToolInput("content_refresh", valid)).toEqual({ success: true, issues: [] });

    for (const field of ["contentId", "refreshFromVersionId", "refreshReason"] as const) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[field];
      const result = validateToolInput("content_refresh", missing);
      expect(result.success).toBe(false);
      expect(result.issues.length).toBeGreaterThan(0);
      expect(() => buildToolUnits("content_refresh", missing, CTX)).toThrow(ToolInputError);
    }
  });

  it("keeps refresh lineage in the frozen producer input and every lifecycle payload", () => {
    const refresh = {
      ...PRODUCE_INPUT,
      contentId: randomUUID(),
      refreshFromVersionId: randomUUID(),
      refreshReason: "Обновить нормы 2026 года",
    };
    const run = buildToolUnits("content_refresh", refresh, CTX);
    const plan = run.units[0]!.payload.plan as PipelinePlan;
    expect(plan.templateId).toBe("content_produce");
    expect(plan.input).toEqual(run.input);
    expect(plan.input).toMatchObject({
      contentId: refresh.contentId,
      refreshFromVersionId: refresh.refreshFromVersionId,
      refreshReason: refresh.refreshReason,
    });
    for (const unit of plan.units.filter((entry) => entry.kind.startsWith("content_"))) {
      expect(unit.payload).toMatchObject({
        contentId: refresh.contentId,
        refreshFromVersionId: refresh.refreshFromVersionId,
        refreshReason: refresh.refreshReason,
      });
    }
  });

  it("matches release operation to publish/rollback job kind in the frozen plan", () => {
    for (const operation of ["publish", "rollback"] as const) {
      const input = { ...RELEASE_INPUT, operation };
      const run = buildToolUnits("content_release", input, CTX);
      const plan = run.units[0]!.payload.plan as PipelinePlan;
      expect(run.units[0]!.kind).toBe("pipeline_orchestrator");
      expect(plan.templateId).toBe("content_release");
      expect(plan.context.projectId).toBe(PROJECT_ID);
      expect((run.input as { projectId?: string }).projectId).toBe(PROJECT_ID);
      expect(plan.input).toEqual(run.input);
      expect(plan.steps).toHaveLength(1);
      expect(plan.units).toHaveLength(1);
      expect(plan.units[0]).toMatchObject({
        kind: operation === "rollback" ? "content_rollback" : "content_publish",
        payload: input,
        costEstimate: 0,
      });
      expect(run.creditsTotal).toBe(0);
    }
  });

  it("rejects unsupported release operations and a release without run project", () => {
    expect(validateToolInput("content_release", {
      ...RELEASE_INPUT,
      operation: "delete",
    }).success).toBe(false);
    expect(() => buildToolUnits("content_release", RELEASE_INPUT, {
      projectId: null,
    })).toThrow(ToolInputError);
  });
});
