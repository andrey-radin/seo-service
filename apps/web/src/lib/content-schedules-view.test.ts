import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentScheduleView } from "./content-view";
import { buildScheduleToolInput, scheduleStatusLabel, scheduleStatusTone } from "./content-schedules-view";
import { submitContentSchedule } from "../components/content-schedules";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const DRAFT_ID = "22222222-2222-4222-8222-222222222222";
const LIVE_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";
const TARGET_ID = "55555555-5555-4555-8555-555555555555";

const schedule = {
  id: "66666666-6666-4666-8666-666666666666",
  projectId: PROJECT,
  itemId: ITEM_ID,
  kind: "content_release",
  cron: "0 9 * * *",
  timezone: "Europe/Moscow",
  status: "paused",
  nextRunAt: "2026-11-28T06:00:00.000Z",
  lastRunAt: null,
  createdAt: "2026-11-27T10:00:00.000Z",
  updatedAt: "2026-11-27T10:00:00.000Z",
} satisfies ContentScheduleView;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("content schedule client contract", () => {
  it("builds a producer input without client-controlled project identity", () => {
    expect(buildScheduleToolInput({
      toolId: "content_produce",
      brand: "Пример",
      topic: "Тема статьи",
      slug: "statya",
      primaryUrl: "https://example.test/statya",
      projectId: "must-not-leak",
      workspaceId: "must-not-leak",
      actor: "must-not-leak",
      createdBy: "must-not-leak",
      initiatedBy: "must-not-leak",
      userId: "must-not-leak",
      payload: "must-not-leak",
      secret: "must-not-leak",
    })).toEqual({
      brand: "Пример",
      topic: "Тема статьи",
      slug: "statya",
      primaryUrl: "https://example.test/statya",
    });
  });

  it("keeps exact refresh lineage and omits release-only fields", () => {
    expect(buildScheduleToolInput({
      toolId: "content_refresh",
      brand: "Пример",
      topic: "Обновление статьи",
      slug: "statya",
      contentId: ITEM_ID,
      refreshFromVersionId: LIVE_ID,
      refreshReason: "Устаревшие данные",
      versionId: DRAFT_ID,
      targetId: TARGET_ID,
      operation: "rollback",
      projectId: "must-not-leak",
      workspaceId: "must-not-leak",
      actor: "must-not-leak",
      createdBy: "must-not-leak",
      initiatedBy: "must-not-leak",
      userId: "must-not-leak",
      payload: "must-not-leak",
      secret: "must-not-leak",
    })).toEqual({
      brand: "Пример",
      topic: "Обновление статьи",
      slug: "statya",
      contentId: ITEM_ID,
      refreshFromVersionId: LIVE_ID,
      refreshReason: "Устаревшие данные",
    });
  });

  it("builds only release fields for an exact version and target", () => {
    expect(buildScheduleToolInput({
      toolId: "content_release",
      contentId: ITEM_ID,
      versionId: DRAFT_ID,
      targetId: TARGET_ID,
      operation: "rollback",
      refreshFromVersionId: LIVE_ID,
      refreshReason: "must-not-leak",
      projectId: "must-not-leak",
      workspaceId: "must-not-leak",
      actor: "must-not-leak",
      createdBy: "must-not-leak",
      initiatedBy: "must-not-leak",
      userId: "must-not-leak",
      payload: "must-not-leak",
      secret: "must-not-leak",
      brand: "must-not-leak",
      topic: "must-not-leak",
      slug: "statya",
    })).toEqual({
      contentId: ITEM_ID,
      versionId: DRAFT_ID,
      targetId: TARGET_ID,
      operation: "rollback",
    });
  });

  it.each([
    ["active", "активно", "emerald"],
    ["paused", "приостановлено", "amber"],
    ["disabled", "отключено", "zinc"],
  ] as const)("labels %s schedules with a distinct public tone", (status, label, tone) => {
    const value = { ...schedule, status } satisfies ContentScheduleView;
    expect(scheduleStatusLabel(value)).toBe(label);
    expect(scheduleStatusTone(value)).toBe(tone);
  });

  it.each([
    {
      toolId: "content_produce",
      form: {
        toolId: "content_produce",
        brand: "Пример",
        topic: "Тема статьи",
        slug: "statya",
        primaryUrl: "https://example.test/statya",
        contentId: ITEM_ID,
        refreshFromVersionId: LIVE_ID,
        refreshReason: "must-not-leak",
        versionId: DRAFT_ID,
        targetId: TARGET_ID,
        operation: "rollback",
      },
      expectedInput: {
        brand: "Пример",
        topic: "Тема статьи",
        slug: "statya",
        primaryUrl: "https://example.test/statya",
      },
    },
    {
      toolId: "content_refresh",
      form: {
        toolId: "content_refresh",
        brand: "Пример",
        topic: "Обновление статьи",
        slug: "statya",
        contentId: ITEM_ID,
        refreshFromVersionId: LIVE_ID,
        refreshReason: "Устаревшие данные",
        versionId: DRAFT_ID,
        targetId: TARGET_ID,
        operation: "rollback",
      },
      expectedInput: {
        brand: "Пример",
        topic: "Обновление статьи",
        slug: "statya",
        contentId: ITEM_ID,
        refreshFromVersionId: LIVE_ID,
        refreshReason: "Устаревшие данные",
      },
    },
    {
      toolId: "content_release",
      form: {
        toolId: "content_release",
        contentId: ITEM_ID,
        versionId: DRAFT_ID,
        targetId: TARGET_ID,
        operation: "rollback",
        brand: "must-not-leak",
        topic: "must-not-leak",
        slug: "statya",
      },
      expectedInput: { contentId: ITEM_ID, versionId: DRAFT_ID, targetId: TARGET_ID, operation: "rollback" },
    },
  ] as const)("submits only the real $toolId input to the project endpoint", async ({ toolId, form, expectedInput }) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ schedule }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await submitContentSchedule({
      projectId: PROJECT,
      form: {
        ...form,
        projectId: "must-not-leak",
        workspaceId: "must-not-leak",
        actor: "must-not-leak",
        createdBy: "must-not-leak",
        initiatedBy: "must-not-leak",
        userId: "must-not-leak",
        payload: "must-not-leak",
        secret: "must-not-leak",
        cron: "0 9 * * *",
        timezone: "Europe/Moscow",
        status: "paused",
      },
    });

    expect(result).toEqual(schedule);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`/api/projects/${PROJECT}/content/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: expect.any(String),
    });
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(options.body))).toEqual({
      toolId,
      input: expectedInput,
      cron: "0 9 * * *",
      timezone: "Europe/Moscow",
      status: "paused",
    });
  });
});
