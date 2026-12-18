import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CustomPipelineSpecError,
  buildCustomPipelinePlan,
  customPipelineSpecSchema,
} from "./custom-pipelines";
import type { ToolBuildContext } from "./types";

/** Спека pipeline-formalization: компиляция spec → FrozenPipelinePlan. */

const PROJECT = randomUUID();
const CTX: ToolBuildContext = { projectId: PROJECT, region: "213", device: "desktop" };
const PROJECT_SCOPE = { id: PROJECT, name: "Site", domain: "example.ru" };

function build(spec: unknown, input: Record<string, unknown> = {}, ctx = CTX) {
  return buildCustomPipelinePlan({
    spec,
    pipelineId: randomUUID(),
    name: "Тестовый сценарий",
    version: 1,
    input,
    ctx,
    project: PROJECT_SCOPE,
  });
}

describe("customPipelineSpecSchema", () => {
  it("валидирует минимальный spec", () => {
    const parsed = customPipelineSpecSchema.safeParse({
      steps: [{ id: "report", ref: "project_report", input: {} }],
    });
    expect(parsed.success).toBe(true);
  });

  it("отклоняет пустые steps и кривые id", () => {
    expect(customPipelineSpecSchema.safeParse({ steps: [] }).success).toBe(false);
    expect(
      customPipelineSpecSchema.safeParse({
        steps: [{ id: "1bad", ref: "project_report" }],
      }).success,
    ).toBe(false);
  });
});

describe("buildCustomPipelinePlan", () => {
  it("tool-шаг: один unit, templateId custom:<id>", () => {
    const plan = build(
      { steps: [{ id: "report", ref: "project_report" }] },
      { projectId: PROJECT },
    );
    expect(plan.templateId).toMatch(/^custom:/);
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("report_render");
    expect(plan.steps[0]!.stepId).toBe("report");
    expect(plan.creditsTotal).toBe(0);
  });

  it("dependsOn: шаг ждёт все units зависимости", () => {
    const plan = build(
      {
        steps: [
          { id: "audit", ref: "quick_audit", input: { url: "https://example.ru/", region: "213" } },
          { id: "report", ref: "project_report", dependsOn: ["audit"] },
        ],
      },
      {},
    );
    // quick_audit pipeline → 4 units, report — 1 unit с dependsOn на все 4.
    expect(plan.units).toHaveLength(5);
    const last = plan.units[4]!;
    expect(last.dependsOn).toEqual([0, 1, 2, 3]);
    expect(plan.steps[4]!.dependsOn).toEqual(plan.steps.slice(0, 4).map((s) => s.stepId));
  });

  it("pipeline-ref без явного kind определяется по реестру", () => {
    const plan = build(
      { steps: [{ id: "digest", ref: "digest_weekly" }] },
      { projectId: PROJECT },
    );
    expect(plan.units[0]!.kind).toBe("report_render");
    expect(plan.units[0]!.payload.reportKind).toBe("weekly_digest");
  });

  it("шаблоны {{project.*}} и {{input.*}} резолвятся в input шага", () => {
    const plan = build(
      {
        steps: [
          {
            id: "audit",
            ref: "quick_audit",
            input: { url: "https://{{project.domain}}/", region: "{{ctx.region}}", depth: "{{input.depth}}" },
          },
        ],
      },
      { depth: 50 },
    );
    const crawl = plan.units.find((unit) => unit.kind === "crawl")!;
    expect(crawl.payload.url).toBe("https://example.ru/");
    expect(crawl.payload.region).toBe("213");
  });

  it("condition skipIf: ложное условие убирает шаг и его units", () => {
    const plan = build(
      {
        steps: [
          { id: "report", ref: "project_report" },
          {
            id: "digest",
            ref: "weekly_digest",
            dependsOn: ["report"],
            condition: { path: "input.withDigest", equals: true },
          },
        ],
      },
      { projectId: PROJECT },
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("report_render");
  });

  it("condition exists: шаг выполняется при наличии поля", () => {
    const plan = build(
      {
        steps: [
          {
            id: "report",
            ref: "project_report",
            condition: { path: "input.projectId", exists: true },
          },
        ],
      },
      { projectId: PROJECT },
    );
    expect(plan.units).toHaveLength(1);
  });

  it("все шаги отфильтрованы → CustomPipelineSpecError", () => {
    expect(() =>
      build(
        {
          steps: [
            {
              id: "report",
              ref: "project_report",
              condition: { path: "input.never", equals: "yes" },
            },
          ],
        },
        {},
      ),
    ).toThrow(CustomPipelineSpecError);
  });

  it("цикл зависимостей → CustomPipelineSpecError", () => {
    expect(() =>
      build(
        {
          steps: [
            { id: "a", ref: "project_report", dependsOn: ["b"] },
            { id: "b", ref: "project_report", dependsOn: ["a"] },
          ],
        },
        { projectId: PROJECT },
      ),
    ).toThrow(CustomPipelineSpecError);
  });

  it("неизвестный dependsOn → CustomPipelineSpecError", () => {
    expect(() =>
      build(
        { steps: [{ id: "a", ref: "project_report", dependsOn: ["ghost"] }] },
        { projectId: PROJECT },
      ),
    ).toThrow(CustomPipelineSpecError);
  });

  it("неразрешённый шаблон → CustomPipelineSpecError", () => {
    expect(() =>
      build(
        {
          steps: [
            { id: "a", ref: "project_report", input: { projectId: "{{project.missing}}" } },
          ],
        },
        { projectId: PROJECT },
      ),
    ).toThrow(CustomPipelineSpecError);
  });

  it("несуществующий ref → ошибка компиляции шага", () => {
    expect(() =>
      build(
        { steps: [{ id: "a", ref: "no_such_tool" }] },
        { projectId: PROJECT },
      ),
    ).toThrow();
  });
});
