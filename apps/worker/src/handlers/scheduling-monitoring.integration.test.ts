import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimDueScheduleOccurrences,
  createContentSchedule,
  createDb,
  contentSchedules,
  listContentSchedules,
  projects,
  users,
  workspaces,
  type DbHandle,
} from "@seo/db";
import { buildPipelinePlan } from "@seo/tools";
import { buildScheduledRun } from "./scheduler";

const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)("operational schedules (PostgreSQL integration)", () => {
  let handle: DbHandle;
  let workspaceId: string;
  let userId: string;
  let projectId: string;
  let scheduleId: string | null = null;
  const now = new Date("2026-11-30T06:00:00.000Z");

  beforeAll(async () => {
    workspaceId = randomUUID();
    userId = randomUUID();
    projectId = randomUUID();
    handle = createDb(DATABASE_URL!);
    await handle.withSystem(async () => {
      await handle.db.insert(workspaces).values({ id: workspaceId, name: "Monitoring schedule integration" });
      await handle.db.insert(users).values({
        id: userId,
        workspaceId,
        email: `monitoring-${userId}@example.test`,
        name: "Monitoring schedule integration",
      });
    });
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.insert(projects).values({
        id: projectId,
        workspaceId,
        ownerId: userId,
        name: "Monitoring schedule integration",
        domain: `monitoring-${workspaceId}.example.test`,
      });
    });
  }, 30_000);

  afterAll(async () => {
    if (!handle) return;
    try {
      await handle.withWorkspace(workspaceId, async () => {
        if (scheduleId) {
          await handle.db.delete(contentSchedules).where(eq(contentSchedules.id, scheduleId));
        }
        await handle.db.delete(projects).where(eq(projects.id, projectId));
      });
    } finally {
      try {
        await handle.withSystem(async () => {
          await handle.db.delete(users).where(eq(users.id, userId));
          await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        });
      } finally {
        await handle.close();
      }
    }
  }, 30_000);

  it("persists, claims and consumes a frozen monitoring pipeline without a content item", async () => {
    const plan = buildPipelinePlan("monitoring", {
      projectId,
      schedule: "weekly",
      periodDays: 28,
      region: "213",
      device: "desktop",
      engine: "yandex",
      method: "cloud",
      keywordCount: 0,
    }, { projectId, region: "213", device: "desktop", method: "cloud" });
    const actor = { userId, workspaceId, role: "user" as const };
    const created = await handle.withWorkspace(workspaceId, () => createContentSchedule(handle.db, actor, {
      projectId,
      itemId: null,
      kind: "monitoring",
      payload: {
        schemaVersion: 1,
        run: {
          kind: "pipeline",
          toolId: "pipeline:monitoring",
          projectId,
          initiatedBy: userId,
          manifest: { inputParams: plan.input, pipelinePlan: plan },
          units: plan.units,
        },
      },
      cron: "* * * * *",
      timezone: "UTC",
      now,
    }));
    scheduleId = created.id;
    expect(created.itemId).toBeNull();

    const claimed = await handle.withWorkspace(workspaceId, () => claimDueScheduleOccurrences(handle.db, {
      workspaceId,
      now: created.nextRunAt,
      limit: 10,
    }));
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ scheduleId, projectId, workspaceId, kind: "monitoring", itemId: null });
    const built = buildScheduledRun(claimed[0]!);
    expect(built.run.toolId).toBe("pipeline:monitoring");
    expect(built.plan.templateId).toBe("monitoring");
    expect(built.plan.input.projectId).toBe(projectId);

    const schedules = await handle.withWorkspace(workspaceId, () => listContentSchedules(handle.db, actor, {
      projectId,
      includeDisabled: true,
      kinds: ["monitoring"],
    }));
    expect(schedules.map((schedule) => schedule.id)).toEqual([scheduleId]);
  }, 30_000);
});
