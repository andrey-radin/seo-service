import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PIPELINES,
  PipelineInputError,
  PipelineNotFoundError,
  buildPipelineUnits,
  getPipelineDescriptor,
  listPipelines,
  pipelineToolId,
  type ToolBuildContext,
} from "./index";

const CTX: ToolBuildContext = { projectId: null };
const PROJECT = randomUUID();
const PROMPT_SET = randomUUID();

function expectDeepFrozen(value: unknown, path = "plan"): void {
  if (value === null || typeof value !== "object") return;
  expect(Object.isFrozen(value), `${path} must be frozen`).toBe(true);
  for (const [key, child] of Object.entries(value)) {
    expectDeepFrozen(child, `${path}.${key}`);
  }
}

const FIXTURES: Record<string, unknown> = {
  quick_audit: {
    projectId: PROJECT,
    url: "https://example.ru/",
    limit: 300,
    region: "213",
  },
  full_diagnostics: {
    projectId: PROJECT,
    url: "https://example.ru/",
    limit: 1000,
    region: "213",
  },
  monitoring: {
    projectId: PROJECT,
    region: "213",
    keywordCount: 10,
    engine: "yandex",
    method: "cloud",
  },
  neuro_monitoring: {
    projectId: PROJECT,
    promptSetId: PROMPT_SET,
    promptCount: 3,
    engines: ["chatgpt", "yandex"],
    region: "213",
  },
  competitors: {
    projectId: PROJECT,
    region: "213",
    keywordCount: 5,
    engine: "yandex",
    method: "cloud",
    depth: 10,
  },
  semantics: {
    projectId: PROJECT,
    phrases: ["купить котёл", "котёл цена"],
    region: "213",
  },
  seo_tags_by_query: {
    projectId: PROJECT,
    queries: ["купить котёл"],
    region: "213",
    engine: "yandex",
    method: "cloud",
  },
  content_produce: {
    projectId: PROJECT,
    brand: "Пример",
    topic: "Как выбрать котёл",
    slug: "kak-vybrat-kotel",
    region: "213",
    semanticCore: ["выбор котла", "котёл для дома"],
    sources: [{ id: "source-1", url: "https://example.ru/guide", title: "Руководство", excerpt: "Проверенный источник" }],
    method: "cloud",
  },
  digest_weekly: {
    projectId: PROJECT,
  },
  content_release: {
    contentId: randomUUID(),
    versionId: randomUUID(),
    targetId: randomUUID(),
    operation: "publish",
  },
};

describe("pipeline templates (§16.1)", () => {
  it("registers every scenario from the spec", () => {
    const ids = listPipelines().map((pipeline) => pipeline.id);
    expect(ids).toEqual([
      "quick_audit",
      "full_diagnostics",
      "monitoring",
      "neuro_monitoring",
      "competitors",
      "semantics",
      "seo_tags_by_query",
      "content_produce",
      "content_release",
      "digest_weekly",
    ]);
    expect(pipelineToolId("quick_audit")).toBe("pipeline:quick_audit");
    expect(() => getPipelineDescriptor("nope")).toThrow(PipelineNotFoundError);
  });

  it.each(PIPELINES.map((pipeline) => pipeline.id))(
    "builds %s as one unit per step with valid forward-only dependencies",
    (templateId) => {
      const plan = buildPipelineUnits(templateId, FIXTURES[templateId], CTX);
      expect(plan.templateId).toBe(templateId);
      expect(plan.steps).toHaveLength(plan.units.length);
      expect(plan.units.length).toBeGreaterThan(0);

      plan.steps.forEach((step, index) => {
        expect(step.unitIndex).toBe(index);
        expect(plan.units[index]!.kind).toBe(step.kind);
        for (const dependency of plan.units[index]!.dependsOn ?? []) {
          expect(dependency).toBeLessThan(index);
        }
      });

      const total = plan.units.reduce((sum, unit) => sum + unit.costEstimate, 0);
      expect(plan.creditsTotal).toBeCloseTo(total, 4);
    },
  );

  it("rejects unknown templates and invalid inputs", () => {
    expect(() => buildPipelineUnits("nope", {}, CTX)).toThrow(PipelineNotFoundError);

    try {
      buildPipelineUnits("quick_audit", { url: "https://example.ru/", region: "213", limit: 10 }, CTX);
      throw new Error("expected PipelineInputError");
    } catch (error) {
      expect(error).toBeInstanceOf(PipelineInputError);
      expect((error as PipelineInputError).issues.some((issue) => issue.startsWith("limit"))).toBe(true);
    }
  });

  it("keeps quick audit cheap: crawl pages plus free evidence steps", () => {
    const plan = buildPipelineUnits("quick_audit", FIXTURES["quick_audit"], CTX);
    expect(plan.steps.map((step) => step.stepId)).toEqual(["crawl", "sitemap", "todo", "report"]);
    expect(plan.creditsTotal).toBe(30);
    expect(plan.units[1]!.dependsOn).toEqual([0]);
    expect(plan.units[2]!.dependsOn).toEqual([0, 1]);
    expect(plan.units[3]!.dependsOn).toEqual([0, 1, 2]);
  });

  it("builds full diagnostics with every findings producer before scores and narrative", () => {
    const plan = buildPipelineUnits("full_diagnostics", FIXTURES["full_diagnostics"], CTX);
    expect(plan.steps.map((step) => step.stepId)).toEqual([
      "crawl",
      "sitemap",
      "checks",
      "integrations",
      "psi_top",
      "extra_audit",
      "filters",
      "scores",
      "llm",
      "todo",
      "report",
    ]);
    expect(plan.creditsTotal).toBe(110);
    expect(plan.units[0]!.payload.mode).toBe("full_diagnostics");

    // Проверки берут URL из краула этого run-а: на момент плана их ещё нет.
    expect(plan.units[2]!.kind).toBe("checks");
    expect(plan.units[2]!.payload).toMatchObject({ mode: "tech_checks", fromCrawl: true });

    // Нарратив и TO DO ждут все источники findings, отчёт — последним.
    expect(plan.units[8]!.dependsOn).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(plan.units[9]!.dependsOn).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const report = plan.steps.find((step) => step.stepId === "report")!;
    expect(report.dependsOn).toEqual([
      "crawl",
      "sitemap",
      "checks",
      "integrations",
      "psi_top",
      "extra_audit",
      "filters",
      "scores",
      "llm",
      "todo",
    ]);
    expect(plan.units[report.unitIndex]!.dependsOn).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("keeps optional full-diagnostics producers in the frozen plan", () => {
    const plan = buildPipelineUnits(
      "full_diagnostics",
      { ...(FIXTURES["full_diagnostics"] as object), includeFilters: false },
      CTX,
    );
    // Неизвестный вход не отключает обязательный producer: unavailable/partial
    // должен быть явно записан обработчиком, а не скрыт отсутствием шага.
    expect(plan.steps.map((step) => step.stepId)).toContain("filters");
    expect(plan.steps.map((step) => step.stepId)).toContain("extra_audit");
    expect(plan.units.find((unit) => unit.kind === "filters_check")?.payload.optional).toBe(true);
    expect(plan.units.find((unit) => unit.kind === "psi_bulk")?.payload.optional).toBe(true);
    expect(plan.units.find((unit) => unit.kind === "extra_audit")?.payload.optional).toBe(true);
  });

  it("adds the SERP clustering step only when requested", () => {
    const without = buildPipelineUnits("semantics", FIXTURES["semantics"], CTX);
    expect(without.steps.map((step) => step.stepId)).toEqual(["suggest", "wordstat", "lemma"]);

    const withTop = buildPipelineUnits(
      "semantics",
      { ...(FIXTURES["semantics"] as object), includeSerpTop: true },
      CTX,
    );
    expect(withTop.steps.map((step) => step.stepId)).toContain("cluster");
    expect(withTop.creditsTotal).toBeGreaterThan(without.creditsTotal);
    const cluster = withTop.steps.find((step) => step.stepId === "cluster")!;
    expect(withTop.units[cluster.unitIndex]!.payload).toMatchObject({
      keywordSetIdRef: "lemmaGroup.save.setId",
      projectId: PROJECT,
    });
    const lemma = withTop.steps.find((step) => step.stepId === "lemma")!;
    expect(withTop.units[lemma.unitIndex]!.payload).toMatchObject({
      projectId: PROJECT,
      saveAsSet: true,
    });
  });

  it("does not fan out inside a template: one unit per step", () => {
    const plan = buildPipelineUnits("competitors", FIXTURES["competitors"], CTX);
    expect(plan.units).toHaveLength(plan.steps.length);
    expect(plan.steps.map((step) => step.stepId)).toEqual(["discovery"]);
  });

  it("resolves SERP lane from explicit method or the enqueue context", () => {
    const explicit = buildPipelineUnits("monitoring", FIXTURES["monitoring"], CTX);
    expect(explicit.units[1]!.laneContext.method).toBe("cloud");

    const fromContext = buildPipelineUnits(
      "monitoring",
      { ...(FIXTURES["monitoring"] as object), method: "auto" },
      { projectId: null, method: "browser" },
    );
    expect(fromContext.units[1]!.laneContext.method).toBe("browser");
  });

  it("prices monitoring by tracked keywords", () => {
    const plan = buildPipelineUnits("monitoring", FIXTURES["monitoring"], CTX);
    expect(plan.creditsTotal).toBe(10);
    const positions = plan.steps.find((step) => step.stepId === "positions")!;
    expect(plan.units[positions.unitIndex]!.costEstimate).toBe(10);
  });

  it("prices neuro monitoring by prompts × engines", () => {
    const plan = buildPipelineUnits("neuro_monitoring", FIXTURES["neuro_monitoring"], CTX);
    expect(plan.creditsTotal).toBe(12);
  });

  it("adds bot access before the neuro aggregate and report", () => {
    const plan = buildPipelineUnits("neuro_monitoring", FIXTURES["neuro_monitoring"], CTX);
    expect(plan.steps.map((step) => step.stepId)).toEqual(["checks", "bot_access", "aggregate", "report"]);
    const botAccess = plan.steps.find((step) => step.stepId === "bot_access")!;
    expect(plan.units[botAccess.unitIndex]).toMatchObject({
      kind: "tool_run",
      payload: { toolId: "ai_bot_access", projectId: PROJECT },
    });
    const aggregate = plan.steps.find((step) => step.stepId === "aggregate")!;
    expect(plan.units[aggregate.unitIndex]!.dependsOn).toEqual([0, 1]);
  });

  it("prices SEO tags by SERP depth", () => {
    const plan = buildPipelineUnits("seo_tags_by_query", FIXTURES["seo_tags_by_query"], CTX);
    expect(plan.creditsTotal).toBe(1);
    expect(plan.units[0]!.kind).toBe("serp_collect");
    expect(plan.units[1]!.kind).toBe("tool_run");
    expect(plan.units[1]!.payload.urlsFromStep).toBe("serp");
    expect(plan.units[1]!.dependsOn).toEqual([0]);
  });

  it("freezes the complete content production lineage before paid generation", () => {
    const context: ToolBuildContext = { projectId: PROJECT, method: "cloud", region: "213" };
    const plan = buildPipelineUnits("content_produce", FIXTURES["content_produce"], context);
    expect(plan.steps.map((step) => step.stepId)).toEqual([
      "plan", "copywriting", "brief", "draft", "edit", "fact_check", "gate",
    ]);
    expect(plan.context).toEqual(context);
    expectDeepFrozen(plan);
    expectDeepFrozen(plan.input, "plan.input");
    expectDeepFrozen(plan.context, "plan.context");
    expectDeepFrozen(plan.steps, "plan.steps");
    expectDeepFrozen(plan.units, "plan.units");
    for (const unit of plan.units) expectDeepFrozen(unit.payload, `plan.units[${unit.unitIndex}].payload`);
    expect(plan.units[2]!.dependsOn).toEqual([0, 1]);
    expect(plan.units[3]!.dependsOn).toEqual([2]);
    expect(plan.units[4]!.costEstimate).toBe(5);
    expect(plan.units[5]!.costEstimate).toBe(0.1);
    expect(plan.units[0]!.payload).toMatchObject({ projectId: PROJECT, slug: "kak-vybrat-kotel" });
    expect(plan.units.at(-1)!.kind).toBe("content_gate");
    expect(() => buildPipelineUnits("content_produce", {
      ...(FIXTURES["content_produce"] as object), method: "browser",
    }, context)).toThrow(PipelineInputError);
  });

  it("requires complete refresh lineage", () => {
    expect(() => buildPipelineUnits("content_produce", {
      ...(FIXTURES["content_produce"] as object), contentId: randomUUID(), refreshFromVersionId: randomUUID(),
    }, CTX)).toThrow(PipelineInputError);
  });

  it("uses distinct frozen release kinds for publish and rollback", () => {
    const publish = buildPipelineUnits("content_release", FIXTURES["content_release"], CTX);
    const rollback = buildPipelineUnits("content_release", {
      ...(FIXTURES["content_release"] as object), operation: "rollback",
    }, CTX);
    expect(publish.units[0]!.kind).toBe("content_publish");
    expect(rollback.units[0]!.kind).toBe("content_rollback");
    expect(rollback.units[0]!.payload).toMatchObject({ operation: "rollback" });
  });
});
