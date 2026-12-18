import { describe, expect, it } from "vitest";
import { LLM_COMPLEX_TASKS, LLM_SIMPLE_TASKS, LLM_TASKS, LLM_TASK_LABELS, chooseTaskModel, type LlmModelFacts } from "./policy";

const models = new Map<string, LlmModelFacts>([
  ["enabled", { id: "enabled", enabled: true, health: "ok" }],
  ["disabled", { id: "disabled", enabled: false, health: "ok" }],
  ["missing", { id: "missing", enabled: true, health: "missing" }],
]);

describe("model selection", () => {
  it("uses the preferred enabled model without a data-policy confirmation", () => {
    expect(chooseTaskModel({
      preferred: "enabled", fallback: [], defaultModel: "missing", facts: models,
    })).toMatchObject({ model: "enabled", source: "setting", reason: null });
  });

  it("uses the first enabled, available fallback and skips disabled or missing models", () => {
    const choice = chooseTaskModel({
      preferred: "disabled", fallback: ["missing", "enabled"], defaultModel: "enabled", facts: models,
    });
    expect(choice).toMatchObject({ model: "enabled", source: "fallback" });
    expect(choice.skipped.map((entry) => entry.model)).toEqual(["disabled", "missing"]);
  });

  it("returns null if no configured model exists or is enabled", () => {
    const choice = chooseTaskModel({
      preferred: "unknown", fallback: ["disabled"], defaultModel: "missing", facts: models,
    });
    expect(choice.model).toBeNull();
    expect(choice.reason).toBeTruthy();
    expect(choice.skipped.map((entry) => entry.model)).toEqual(["unknown", "disabled", "missing"]);
  });

  it("splits only implemented tasks into smart and simple presets", () => {
    expect(LLM_COMPLEX_TASKS).toEqual(["diagnostics_narrative", "content_generate", "project_chat", "citation_quality"]);
    expect(LLM_SIMPLE_TASKS).toEqual(["meta_tag_edit", "topics_generate"]);
    expect([...LLM_COMPLEX_TASKS, ...LLM_SIMPLE_TASKS].every((task) => LLM_TASKS.includes(task))).toBe(true);
  });

  it("keeps a label for each configured LLM task", () => {
    for (const task of LLM_TASKS) expect(LLM_TASK_LABELS[task]).toBeTruthy();
  });
});
