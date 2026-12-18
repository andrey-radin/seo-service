import type { ContentScheduleView } from "./content-view";

export type ContentScheduleToolId = "content_produce" | "content_refresh" | "content_release";

export interface ContentScheduleToolForm {
  toolId: ContentScheduleToolId;
  brand?: string;
  topic?: string;
  slug?: string;
  primaryUrl?: string;
  contentId?: string;
  refreshFromVersionId?: string;
  refreshReason?: string;
  versionId?: string;
  targetId?: string;
  operation?: "publish" | "rollback";
  [key: string]: unknown;
}

export interface ContentScheduleForm extends ContentScheduleToolForm {
  cron: string;
  timezone: string;
  status: "active" | "paused";
}

function producerInput(form: ContentScheduleToolForm): Record<string, unknown> {
  return {
    brand: form.brand ?? "",
    topic: form.topic ?? "",
    slug: form.slug ?? "",
    ...(form.primaryUrl ? { primaryUrl: form.primaryUrl } : {}),
  };
}

/** Explicit allowlists keep tenant identity and other modes' fields out of requests. */
export function buildScheduleToolInput(form: ContentScheduleToolForm): Record<string, unknown> {
  if (form.toolId === "content_release") {
    return {
      contentId: form.contentId ?? "",
      versionId: form.versionId ?? "",
      targetId: form.targetId ?? "",
      operation: form.operation ?? "publish",
    };
  }
  if (form.toolId === "content_refresh") {
    return {
      ...producerInput(form),
      contentId: form.contentId ?? "",
      refreshFromVersionId: form.refreshFromVersionId ?? "",
      refreshReason: form.refreshReason ?? "",
    };
  }
  return producerInput(form);
}

export function scheduleStatusLabel(schedule: Pick<ContentScheduleView, "status">): string {
  if (schedule.status === "active") return "активно";
  if (schedule.status === "paused") return "приостановлено";
  return "отключено";
}

export function scheduleStatusTone(schedule: Pick<ContentScheduleView, "status">): "emerald" | "amber" | "zinc" {
  if (schedule.status === "active") return "emerald";
  if (schedule.status === "paused") return "amber";
  return "zinc";
}

export async function submitContentSchedule(input: {
  projectId: string;
  form: ContentScheduleForm;
}): Promise<ContentScheduleView> {
  const response = await fetch(`/api/projects/${input.projectId}/content/schedules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      toolId: input.form.toolId,
      input: buildScheduleToolInput(input.form),
      cron: input.form.cron,
      timezone: input.form.timezone,
      status: input.form.status,
    }),
  });
  const data = await response.json() as { schedule?: ContentScheduleView; error?: string };
  if (!response.ok || !data.schedule) throw new Error(data.error ?? "Не удалось создать расписание");
  return data.schedule;
}
