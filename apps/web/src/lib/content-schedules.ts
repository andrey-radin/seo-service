import { z } from "zod";
import type { Actor } from "@seo/db";
import { buildPipelinePlan, buildToolUnits, pipelineToolId, type ToolBuildContext } from "@seo/tools";
import {
  contentScheduleSnapshotSchema,
  type ContentScheduleSnapshot,
  type EnqueueRunInput,
} from "@seo/shared";

export type ContentScheduleToolId = "content_produce" | "content_refresh" | "content_release";
export type ContentScheduleKind = "content_produce" | "content_release";

export const contentScheduleBodySchema = z.object({
  toolId: z.enum(["content_refresh", "content_release"]),
  input: z.record(z.string(), z.unknown()),
  cron: z.string().trim().min(1).max(100),
  timezone: z.string().trim().min(1).max(100).default("Europe/Moscow"),
  status: z.enum(["active", "paused"]).default("active"),
}).strict();

export const contentSchedulePatchSchema = z.object({
  status: z.enum(["active", "paused", "disabled"]),
}).strict();

export type OperationalScheduleTemplateId = "monitoring" | "neuro_monitoring" | "digest_weekly";
export type OperationalScheduleFrequency = "daily" | "weekly" | "monthly";

export const projectScheduleBodySchema = z.object({
  templateId: z.enum(["monitoring", "neuro_monitoring", "digest_weekly"]),
  input: z.record(z.string(), z.unknown()),
  frequency: z.enum(["daily", "weekly", "monthly"]),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().trim().min(1).max(100).default("Europe/Moscow"),
  status: z.enum(["active", "paused"]).default("active"),
}).strict();

export function monitoringScheduleCron(frequency: OperationalScheduleFrequency, time: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error("Время должна быть в формате HH:MM");
  }
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  if (frequency === "daily") return `${minute} ${hour} * * *`;
  if (frequency === "weekly") return `${minute} ${hour} * * 1`;
  return `${minute} ${hour} 1 * *`;
}

interface ScheduleProject {
  settings: {
    region?: string[];
    deviceDefault?: "desktop" | "mobile" | "tablet";
  };
}

export function scheduleKindForTool(toolId: ContentScheduleToolId): ContentScheduleKind {
  return toolId === "content_release" ? "content_release" : "content_produce";
}

/**
 * Builds the same normalized tool units as manual enqueue, then persists them as
 * an immutable schedule snapshot. The caller never supplies tenant identity.
 */
export function buildContentScheduleSnapshot(input: {
  projectId: string;
  actor: Actor;
  toolId: ContentScheduleToolId;
  input: Record<string, unknown>;
  project: ScheduleProject;
  keywordSetSize?: number;
}): ContentScheduleSnapshot {
  const region = input.project.settings.region?.[0];
  const device = input.project.settings.deviceDefault;
  const context: ToolBuildContext = {
    projectId: input.projectId,
    ...(region ? { region } : {}),
    ...(device ? { device } : {}),
    ...(input.keywordSetSize === undefined ? {} : { keywordSetSize: input.keywordSetSize }),
  };
  const plan = buildToolUnits(input.toolId, { ...input.input, projectId: input.projectId }, context);
  const run: EnqueueRunInput = {
    kind: "tool",
    toolId: plan.toolId,
    projectId: input.projectId,
    initiatedBy: input.actor.userId,
    manifest: { inputParams: plan.input as Record<string, unknown> },
    units: plan.units,
  };
  return contentScheduleSnapshotSchema.parse({ schemaVersion: 1, run });
}

export function buildOperationalScheduleSnapshot(input: {
  projectId: string;
  actor: Actor;
  templateId: OperationalScheduleTemplateId;
  input: Record<string, unknown>;
  project: ScheduleProject;
  keywordSetSize?: number;
  promptSetSize?: number;
}): ContentScheduleSnapshot {
  const region = input.project.settings.region?.[0];
  const device = input.project.settings.deviceDefault;
  const context: ToolBuildContext = {
    projectId: input.projectId,
    ...(region ? { region } : {}),
    ...(device ? { device } : {}),
    ...(input.keywordSetSize === undefined ? {} : { keywordSetSize: input.keywordSetSize }),
    ...(input.promptSetSize === undefined ? {} : { promptSetSize: input.promptSetSize }),
  };
  const plan = buildPipelinePlan(input.templateId, { ...input.input, projectId: input.projectId }, context);
  const run: EnqueueRunInput = {
    kind: "pipeline",
    toolId: pipelineToolId(input.templateId),
    projectId: input.projectId,
    initiatedBy: input.actor.userId,
    manifest: {
      inputParams: plan.input as Record<string, unknown>,
      pipelinePlan: plan,
    },
    units: plan.units,
  };
  return contentScheduleSnapshotSchema.parse({ schemaVersion: 1, run });
}
