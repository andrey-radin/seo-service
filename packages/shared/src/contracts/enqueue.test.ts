import { describe, expect, it } from "vitest";
import {
  enqueueRunSchema,
  frozenPipelinePlanSchema,
  type FrozenPipelinePlan,
} from "./enqueue";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

function unit(index: number, dependsOn?: number[], kind: "content_verify" | "content_gate" = "content_verify") {
  return {
    kind,
    payload: { index },
    laneContext: {},
    unitIndex: index,
    ...(dependsOn ? { dependsOn } : {}),
    costEstimate: 1,
    costUsdEstimate: 0,
  };
}

function plan(): FrozenPipelinePlan {
  return {
    templateId: "content_release",
    specId: "F-T1-15",
    titleRu: "Release",
    input: {},
    context: { projectId: PROJECT_ID },
    steps: [
      { stepId: "verify", order: 10, kind: "content_verify", toolId: "verify", dependsOn: [], unitIndex: 0 },
      { stepId: "gate", order: 20, kind: "content_gate", toolId: "gate", dependsOn: ["verify"], unitIndex: 1 },
    ],
    units: [unit(0), unit(1, [0], "content_gate")],
    creditsTotal: 2,
    costUsdTotal: 0,
  };
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    kind: "pipeline",
    projectId: PROJECT_ID,
    initiatedBy: USER_ID,
    manifest: { pipelinePlan: plan() },
    units: plan().units,
    ...overrides,
  };
}

describe("frozenPipelinePlanSchema executable plan invariants", () => {
  it("accepts a complete, position-indexed, forward-only plan", () => {
    expect(frozenPipelinePlanSchema.safeParse(plan()).success).toBe(true);
  });

  it.each([
    ["missing unit coverage", (value: FrozenPipelinePlan) => { value.steps.pop(); }],
    ["unit index not equal to position", (value: FrozenPipelinePlan) => { value.units[0]!.unitIndex = 7; }],
    ["step index not equal to position", (value: FrozenPipelinePlan) => { value.steps[1]!.unitIndex = 0; }],
    ["unordered steps", (value: FrozenPipelinePlan) => { value.steps.reverse(); }],
    ["duplicate step id", (value: FrozenPipelinePlan) => { value.steps[1]!.stepId = value.steps[0]!.stepId; }],
    ["unknown step dependency", (value: FrozenPipelinePlan) => { value.steps[1]!.dependsOn = ["missing"]; }],
    ["step dependencies omitted", (value: FrozenPipelinePlan) => { value.steps[1]!.dependsOn = []; }],
    ["step dependencies added", (value: FrozenPipelinePlan) => { value.steps[0]!.dependsOn = ["gate"]; }],
    ["unit dependency does not match step", (value: FrozenPipelinePlan) => { value.units[1]!.dependsOn = []; }],
    ["self dependency", (value: FrozenPipelinePlan) => { value.units[1]!.dependsOn = [1]; value.steps[1]!.dependsOn = ["gate"]; }],
    ["duplicate unit dependency", (value: FrozenPipelinePlan) => { value.units[1]!.dependsOn = [0, 0]; value.steps[1]!.dependsOn = ["verify", "verify"]; }],
  ] satisfies Array<[string, (value: FrozenPipelinePlan) => void]>)("rejects %s", (_name, mutate) => {
    const value = plan();
    mutate(value);
    expect(frozenPipelinePlanSchema.safeParse(value).success).toBe(false);
  });
});

describe("enqueueRunSchema frozen planning boundaries", () => {
  it("requires a frozen plan for pipeline runs", () => {
    expect(enqueueRunSchema.safeParse(run({ manifest: {} })).success).toBe(false);
  });

  it("requires a frozen plan on a pipeline orchestrator", () => {
    const frozen = plan();
    const orchestrator = {
      kind: "pipeline_orchestrator",
      payload: { templateId: frozen.templateId },
      laneContext: {},
      costEstimate: frozen.creditsTotal,
      costUsdEstimate: 0,
    };
    expect(enqueueRunSchema.safeParse(run({ kind: "tool", manifest: {}, units: [orchestrator] })).success).toBe(false);
  });

  it("accepts an orchestrator whose cost matches its frozen plan", () => {
    const frozen = plan();
    const orchestrator = {
      kind: "pipeline_orchestrator",
      payload: { templateId: frozen.templateId, plan: frozen },
      laneContext: {},
      costEstimate: frozen.creditsTotal,
      costUsdEstimate: 0,
    };
    expect(enqueueRunSchema.safeParse(run({ kind: "tool", manifest: {}, units: [orchestrator] })).success).toBe(true);
  });

  it("rejects an orchestrator whose cost differs from its frozen plan", () => {
    const frozen = plan();
    const orchestrator = {
      kind: "pipeline_orchestrator",
      payload: { templateId: frozen.templateId, plan: frozen },
      laneContext: {},
      costEstimate: frozen.creditsTotal + 1,
      costUsdEstimate: 0,
    };
    expect(enqueueRunSchema.safeParse(run({ kind: "tool", manifest: {}, units: [orchestrator] })).success).toBe(false);
  });

  it.each([
    ["self", [1]],
    ["forward", [2]],
    ["out of range", [3]],
    ["duplicate", [0, 0]],
  ] satisfies Array<[string, number[]]>)("rejects %s unit dependencies", (_name, dependencies) => {
    const units = [unit(0), { ...unit(1), dependsOn: dependencies }, unit(2)];
    expect(enqueueRunSchema.safeParse(run({ manifest: {}, kind: "tool", units })).success).toBe(false);
  });

  it("rejects a unit index that differs from its position", () => {
    expect(enqueueRunSchema.safeParse(run({
      kind: "tool",
      manifest: {},
      units: [{ ...unit(0), unitIndex: 2 }, unit(1)],
    })).success).toBe(false);
  });
});
