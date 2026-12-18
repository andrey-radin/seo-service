import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ToolInputError } from "@seo/tools";
import type { Actor, listContentSchedules } from "@seo/db";
import { contentScheduleView } from "./content-dto";
import {
  buildContentScheduleSnapshot,
  buildOperationalScheduleSnapshot,
  contentScheduleBodySchema,
  contentSchedulePatchSchema,
  monitoringScheduleCron,
  projectScheduleBodySchema,
  scheduleKindForTool,
} from "./content-schedules";

const PROJECT = randomUUID();
const USER = randomUUID();
const WORKSPACE = randomUUID();
const ACTOR: Actor = { userId: USER, workspaceId: WORKSPACE, role: "user" };

function produceInput(overrides: Record<string, unknown> = {}) {
  return {
    projectId: randomUUID(),
    brand: "Пример",
    topic: "Как выбрать SEO-инструмент",
    slug: "kak-vybrat-seo-instrument",
    semanticCore: ["seo-инструмент"],
    sources: [],
    ...overrides,
  };
}

describe("content schedule snapshot builder", () => {
  it("freezes the real content tool plan with the session project and actor", () => {
    const snapshot = buildContentScheduleSnapshot({
      projectId: PROJECT,
      actor: ACTOR,
      toolId: "content_produce",
      input: produceInput(),
      project: { settings: { region: ["213"], deviceDefault: "mobile" } },
    });

    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.run).toMatchObject({
      kind: "tool",
      toolId: "content_produce",
      projectId: PROJECT,
      initiatedBy: USER,
    });
    expect(snapshot.run.units).toHaveLength(1);
    expect(snapshot.run.units[0]).toMatchObject({
      kind: "pipeline_orchestrator",
      payload: {
        templateId: "content_produce",
        input: { projectId: PROJECT },
        plan: {
          templateId: "content_produce",
          context: { projectId: PROJECT, region: "213", device: "mobile" },
          input: { projectId: PROJECT },
        },
      },
    });
    expect(snapshot.run.manifest.inputParams).toMatchObject({ projectId: PROJECT });
  });

  it("keeps refresh lineage in the frozen plan while using the producer template", () => {
    const contentId = randomUUID();
    const versionId = randomUUID();
    const snapshot = buildContentScheduleSnapshot({
      projectId: PROJECT,
      actor: ACTOR,
      toolId: "content_refresh",
      input: produceInput({ contentId, refreshFromVersionId: versionId, refreshReason: "Устаревшие данные" }),
      project: { settings: {} },
    });

    expect(scheduleKindForTool("content_refresh")).toBe("content_produce");
    expect(snapshot.run.toolId).toBe("content_refresh");
    expect(snapshot.run.units[0]?.payload.plan).toMatchObject({
      templateId: "content_produce",
      input: { contentId, refreshFromVersionId: versionId, refreshReason: "Устаревшие данные" },
    });
  });

  it("rejects invalid tool input before a schedule can be persisted", () => {
    expect(() => buildContentScheduleSnapshot({
      projectId: PROJECT,
      actor: ACTOR,
      toolId: "content_release",
      input: { contentId: randomUUID() },
      project: { settings: {} },
    })).toThrow(ToolInputError);
  });

  it("accepts only refresh and release schedule tools and explicit status changes", () => {
    expect(contentScheduleBodySchema.safeParse({
      toolId: "content_produce",
      input: produceInput(),
      cron: "0 9 * * *",
    }).success).toBe(false);
    expect(contentScheduleBodySchema.safeParse({
      toolId: "content_refresh",
      input: produceInput({ contentId: randomUUID(), refreshFromVersionId: randomUUID(), refreshReason: "Устаревшие данные" }),
      cron: "0 9 * * *",
    }).success).toBe(true);
    expect(contentScheduleBodySchema.safeParse({
      toolId: "content_refresh",
      input: produceInput({ contentId: randomUUID(), refreshFromVersionId: randomUUID(), refreshReason: "Устаревшие данные" }),
      cron: "0 9 * * *",
      payload: { raw: true },
    }).success).toBe(false);
    expect(contentSchedulePatchSchema.safeParse({ status: "paused" }).success).toBe(true);
    expect(contentSchedulePatchSchema.safeParse({ status: "deleted" }).success).toBe(false);
  });
});

describe("operational schedule snapshot builder", () => {
  it.each(["monitoring", "neuro_monitoring"] as const)(
    "freezes the real %s pipeline with the session project and actor",
    (templateId) => {
      const input = templateId === "monitoring"
        ? { periodDays: 28, region: "213", device: "desktop", schedule: "weekly" }
        : { promptSetId: randomUUID(), promptCount: 2, engines: ["yandex"], schedule: "weekly", region: "213" };
      const snapshot = buildOperationalScheduleSnapshot({
        projectId: PROJECT,
        actor: ACTOR,
        templateId,
        input,
        project: { settings: { region: ["213"], deviceDefault: "mobile" } },
      });
      expect(snapshot.run).toMatchObject({
        kind: "pipeline",
        toolId: `pipeline:${templateId}`,
        projectId: PROJECT,
        initiatedBy: USER,
      });
      expect(snapshot.run.manifest.pipelinePlan).toMatchObject({
        templateId,
        context: { projectId: PROJECT, region: "213", device: "mobile" },
        input: { projectId: PROJECT },
      });
      expect(snapshot.run.manifest.inputParams).toMatchObject({ projectId: PROJECT });
    },
  );

  it("turns simple frequency and time into a strict five-field cron", () => {
    expect(monitoringScheduleCron("daily", "09:30")).toBe("30 9 * * *");
    expect(monitoringScheduleCron("weekly", "09:30")).toBe("30 9 * * 1");
    expect(monitoringScheduleCron("monthly", "09:30")).toBe("30 9 1 * *");
    expect(() => monitoringScheduleCron("weekly", "24:00")).toThrow();
  });

  it("accepts only operational templates and strict simple schedule fields", () => {
    expect(projectScheduleBodySchema.safeParse({
      templateId: "monitoring",
      input: {},
      frequency: "weekly",
      time: "09:30",
    }).success).toBe(true);
    expect(projectScheduleBodySchema.safeParse({
      templateId: "content_produce",
      input: {},
      frequency: "weekly",
      time: "09:30",
    }).success).toBe(false);
    expect(projectScheduleBodySchema.safeParse({
      templateId: "monitoring",
      input: {},
      frequency: "weekly",
      time: "9:30",
      cron: "0 9 * * *",
    }).success).toBe(false);
  });
});

type ScheduleRow = Awaited<ReturnType<typeof listContentSchedules>>[number];
const DTO_NOW = new Date("2026-11-27T10:00:00.000Z");

function scheduleRow(): ScheduleRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    projectId: "33333333-3333-4333-8333-333333333333",
    itemId: null,
    kind: "content_produce",
    payload: { schemaVersion: 1, run: { initiatedBy: "private-actor" } },
    cron: "0 9 * * *",
    timezone: "Europe/Moscow",
    status: "active",
    nextRunAt: DTO_NOW,
    lastRunAt: null,
    createdBy: "44444444-4444-4444-8444-444444444444",
    createdAt: DTO_NOW,
    updatedAt: DTO_NOW,
  };
}

describe("content schedule DTO", () => {
  it("serializes only public scheduling fields and never leaks the frozen payload", () => {
    expect(contentScheduleView(scheduleRow())).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "33333333-3333-4333-8333-333333333333",
      itemId: null,
      kind: "content_produce",
      cron: "0 9 * * *",
      timezone: "Europe/Moscow",
      status: "active",
      nextRunAt: DTO_NOW.toISOString(),
      lastRunAt: null,
      createdAt: DTO_NOW.toISOString(),
      updatedAt: DTO_NOW.toISOString(),
    });
  });
});
