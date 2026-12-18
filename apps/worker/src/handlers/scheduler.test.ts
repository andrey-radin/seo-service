import { randomUUID } from "node:crypto";
import {
  contentItems,
  contentSchedules,
  createContentSchedule,
  projects,
  scheduleOccurrences,
  updateContentSchedule,
} from "@seo/db";
import {
  JobError,
  frozenPipelinePlanSchema,
  type ContentScheduleSnapshot,
  type FrozenPipelinePlan,
} from "@seo/shared";
import { buildPipelinePlan } from "@seo/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildScheduledRun,
  createSchedulerHandler,
  type ScheduledOccurrence,
  type SchedulerHandlerDeps,
} from "./scheduler";
import { createTestContext } from "./test-support";

import type * as DbModule from "@seo/db";
import type * as ClientModule from "../../../../packages/db/src/client";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));
// Repository functions import the scope reader directly, not through the barrel.
vi.mock("../../../../packages/db/src/client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const ITEM = "55555555-5555-4555-8555-555555555555";
const VERSION = "66666666-6666-4666-8666-666666666666";
const TARGET = "77777777-7777-4777-8777-777777777777";
const PROMPT_SET = "abababab-abab-4bab-8bab-abababababab";
const OCCURRENCE = "88888888-8888-4888-8888-888888888888";
const SCHEDULE = "99999999-9999-4999-8999-999999999999";
const RUN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-11-26T10:00:00Z");

function snapshot(
  kind: "content_produce" | "content_release" = "content_produce",
  input: Record<string, unknown> = kind === "content_produce" ? {
    projectId: PROJECT,
    contentId: ITEM,
    refreshFromVersionId: VERSION,
    refreshReason: "Плановое обновление",
    brand: "Пример",
    topic: "Проверяемая SEO-статья",
    slug: "proveryaemaya-statya",
    method: "cloud",
  } : {
    contentId: ITEM,
    versionId: VERSION,
    targetId: TARGET,
    operation: "rollback",
  },
): ContentScheduleSnapshot {
  const plan = buildPipelinePlan(kind, input, { projectId: PROJECT, method: "cloud", region: "213" });
  return {
    schemaVersion: 1,
    run: {
      kind: "pipeline",
      toolId: `pipeline:${kind}`,
      projectId: PROJECT,
      initiatedBy: USER,
      manifest: { pipelinePlan: plan },
      units: plan.units,
    },
  };
}

function operationalSnapshot(kind: "monitoring" | "neuro_monitoring"): ContentScheduleSnapshot {
  const input = kind === "monitoring"
    ? {
        projectId: PROJECT,
        schedule: "weekly",
        periodDays: 28,
        region: "213",
        device: "desktop",
        engine: "yandex",
        method: "cloud",
        keywordCount: 2,
      }
    : {
        projectId: PROJECT,
        promptSetId: PROMPT_SET,
        promptCount: 2,
        engines: ["yandex"],
        schedule: "weekly",
        region: "213",
      };
  const plan = buildPipelinePlan(kind, input, { projectId: PROJECT, method: "cloud", region: "213" });
  return {
    schemaVersion: 1,
    run: {
      kind: "pipeline",
      toolId: `pipeline:${kind}`,
      projectId: PROJECT,
      initiatedBy: USER,
      manifest: { pipelinePlan: plan },
      units: plan.units,
    },
  };
}

function frozenPlan(snapshot: ContentScheduleSnapshot): FrozenPipelinePlan {
  return frozenPipelinePlanSchema.parse(snapshot.run.manifest.pipelinePlan);
}

function occurrence(overrides: Partial<ScheduledOccurrence> = {}): ScheduledOccurrence {
  return {
    occurrenceId: OCCURRENCE,
    scheduleId: SCHEDULE,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    itemId: ITEM,
    kind: "content_produce",
    payload: snapshot(),
    cron: "0 * * * *",
    timezone: "UTC",
    scheduledAt: NOW,
    idempotencyKey: NOW.toISOString(),
    createdBy: USER,
    creatorRole: "user",
    failureCount: 0,
    ...overrides,
  };
}

function dependencies(items: ScheduledOccurrence[] = [occurrence()]) {
  return {
    claim: vi.fn<SchedulerHandlerDeps["claim"]>(async () => items),
    enqueue: vi.fn<SchedulerHandlerDeps["enqueue"]>(async () => ({ runId: RUN })),
    markEnqueued: vi.fn<SchedulerHandlerDeps["markEnqueued"]>(async () => true),
    retry: vi.fn<SchedulerHandlerDeps["retry"]>(async () => true),
    fail: vi.fn<SchedulerHandlerDeps["fail"]>(async () => true),
    now: () => NOW,
  };
}

function context(payload: Record<string, unknown> = { workspaceId: WORKSPACE }) {
  const result = createTestContext({ kind: "schedule_tick", payload });
  result.ctx.queue.getWorkspaceId = vi.fn(async () => WORKSPACE);
  return result;
}

/** Small predicate-free persistence double for the create/update contract seam. */
function scheduleDatabase(initial?: Record<string, unknown>) {
  let stored: Record<string, unknown> | undefined = initial;
  const rows: Record<string, unknown>[] = [{ id: ITEM, workspaceId: WORKSPACE, projectId: PROJECT }];
  const db = {
    async transaction<T>(operation: (tx: unknown) => Promise<T>): Promise<T> {
      return operation(db);
    },
    select() {
      let table: unknown;
      const builder = {
        from(value: unknown) { table = value; return builder; },
        where() { return builder; },
        limit() { return builder; },
        for() { return builder; },
        then<T>(resolve: (value: unknown[]) => T) {
          if (table === projects) {
            return Promise.resolve(resolve([{ id: PROJECT, workspaceId: WORKSPACE, ownerId: USER }]));
          }
          if (table === contentItems) return Promise.resolve(resolve(rows));
          if (table === contentSchedules) return Promise.resolve(resolve(stored ? [stored] : []));
          throw new Error("Unexpected schedule test select");
        },
      };
      return builder;
    },
    insert(table: unknown) {
      let values: Record<string, unknown> = {};
      const builder = {
        values(value: Record<string, unknown>) { values = value; return builder; },
        async returning() {
          if (table !== contentSchedules) throw new Error("Unexpected schedule test insert");
          stored = { id: SCHEDULE, createdAt: NOW, updatedAt: NOW, ...values };
          return [stored];
        },
      };
      return builder;
    },
    update(table: unknown) {
      let values: Record<string, unknown> = {};
      const builder = {
        set(value: Record<string, unknown>) { values = value; return builder; },
        where() { return builder; },
        async returning() {
          if (table === contentSchedules) {
            if (!stored) return [];
            Object.assign(stored, values);
            return [stored];
          }
          if (table === scheduleOccurrences) return [];
          throw new Error("Unexpected schedule test update");
        },
      };
      return builder;
    },
  };
  return { db, stored: () => stored };
}

beforeEach(() => {
  scope.workspaceId = WORKSPACE;
});

describe("scheduled run construction", () => {
  it.each(["monitoring", "neuro_monitoring"] as const)(
    "builds the frozen %s operational pipeline without rebuilding it",
    (kind) => {
      const payload = operationalSnapshot(kind);
      const claimed = {
        ...occurrence(),
        kind: kind as never,
        itemId: null,
        payload,
      };
      const { run, plan } = buildScheduledRun(claimed);
      expect(run).toEqual(payload.run);
      expect(plan.templateId).toBe(kind);
      expect(plan.context.projectId).toBe(PROJECT);
      expect(plan.input.projectId).toBe(PROJECT);
    },
  );

  it("rejects an operational schedule whose frozen template does not match its kind", () => {
    const payload = operationalSnapshot("monitoring");
    const claimed = {
      ...occurrence(),
      kind: "neuro_monitoring" as never,
      itemId: null,
      payload,
    };
    expect(() => buildScheduledRun(claimed)).toThrowError(expect.objectContaining({
      code: "validation",
      detail: expect.stringContaining("does not match schedule kind"),
    }));
  });

  it("rejects recurring production without an existing item and complete refresh lineage", () => {
    const unsafe = snapshot();
    const plan = frozenPlan(unsafe);
    const input = { ...plan.input };
    delete input.contentId;
    delete input.refreshFromVersionId;
    delete input.refreshReason;
    unsafe.run.manifest.pipelinePlan = { ...plan, input };
    const claimed = { ...occurrence(), itemId: null, payload: unsafe };
    expect(() => buildScheduledRun(claimed)).toThrowError(expect.objectContaining({
      code: "validation",
      detail: expect.stringContaining("refresh lineage"),
    }));
  });

  it("builds a real frozen produce pipeline with copywriting and unchanged manifest", () => {
    const frozen = occurrence();
    const { run, plan } = buildScheduledRun(frozen);
    expect(run.kind).toBe("pipeline");
    expect(run.toolId).toBe("pipeline:content_produce");
    expect(run.units.map((unit) => unit.kind)).toContain("tz_copywriting");
    expect(run.units.map((unit) => unit.kind)).toContain("content_brief");
    expect(run.units.map((unit) => unit.kind)).not.toContain("enqueue_unit");
    expect(run.manifest).toEqual((frozen.payload as ContentScheduleSnapshot).run.manifest);
    expect(plan).toEqual((frozen.payload as ContentScheduleSnapshot).run.manifest.pipelinePlan);
  });

  it("rejects new recurring-production schedules at the repository boundary", async () => {
    const { db, stored } = scheduleDatabase();
    const unsafe = snapshot();
    const plan = frozenPlan(unsafe);
    const input = { ...plan.input };
    delete input.contentId;
    delete input.refreshFromVersionId;
    delete input.refreshReason;
    unsafe.run.manifest.pipelinePlan = { ...plan, input };

    await expect(createContentSchedule(db as never, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, {
      projectId: PROJECT,
      kind: "content_produce",
      payload: unsafe,
      cron: "0 * * * *",
      now: NOW,
    })).rejects.toMatchObject({ name: "ScheduleValidationError" });
    expect(stored()).toBeUndefined();
  });

  it("allows a legacy unsafe schedule to be disabled but not resumed", async () => {
    const unsafe = snapshot();
    const plan = frozenPlan(unsafe);
    const input = { ...plan.input };
    delete input.contentId;
    delete input.refreshFromVersionId;
    delete input.refreshReason;
    unsafe.run.manifest.pipelinePlan = { ...plan, input };
    const { db, stored } = scheduleDatabase({
      id: SCHEDULE,
      workspaceId: WORKSPACE,
      projectId: PROJECT,
      itemId: null,
      kind: "content_produce",
      payload: unsafe,
      cron: "0 * * * *",
      timezone: "UTC",
      status: "active",
      nextRunAt: NOW,
      lastRunAt: null,
      createdBy: USER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const actor = { userId: USER, workspaceId: WORKSPACE, role: "user" as const };

    await expect(updateContentSchedule(db as never, actor, SCHEDULE, { status: "disabled", now: NOW }))
      .resolves.toMatchObject({ status: "disabled" });
    await expect(updateContentSchedule(db as never, actor, SCHEDULE, { status: "active", now: NOW }))
      .rejects.toMatchObject({ name: "ScheduleValidationError" });
    expect(stored()).toMatchObject({ status: "disabled", payload: unsafe });
  });

  it("persists a release item inferred from the frozen input and consumes that same identity", async () => {
    const { db, stored } = scheduleDatabase();
    const payload = snapshot("content_release");
    const created = await createContentSchedule(db as never, {
      userId: USER, workspaceId: WORKSPACE, role: "user",
    }, {
      projectId: PROJECT,
      kind: "content_release",
      payload,
      cron: "0 * * * *",
      now: NOW,
    });
    expect(created.itemId).toBe(ITEM);
    const claimed = occurrence({
      kind: "content_release",
      itemId: created.itemId,
      payload: stored()!.payload as Record<string, unknown>,
    });
    expect(buildScheduledRun(claimed).plan.input.contentId).toBe(ITEM);
  });

  it.each(["monitoring", "neuro_monitoring"] as const)(
    "persists a %s schedule without requiring a content item",
    async (kind) => {
      const { db, stored } = scheduleDatabase();
      const created = await createContentSchedule(db as never, {
        userId: USER, workspaceId: WORKSPACE, role: "user",
      }, {
        projectId: PROJECT,
        itemId: null,
        kind: kind as never,
        payload: operationalSnapshot(kind),
        cron: "0 9 * * *",
        now: NOW,
      });
      expect(created).toMatchObject({ kind, itemId: null, projectId: PROJECT });
      expect(stored()).toMatchObject({ kind, itemId: null, payload: operationalSnapshot(kind) });
    },
  );

  it("rejects invalid update snapshots without replacing the persisted definition", async () => {
    const { db, stored } = scheduleDatabase();
    const actor = { userId: USER, workspaceId: WORKSPACE, role: "user" as const };
    await createContentSchedule(db as never, actor, {
      projectId: PROJECT,
      kind: "content_produce",
      payload: snapshot(),
      cron: "0 * * * *",
      now: NOW,
    });
    const before = stored();
    const foreignProject = snapshot();
    foreignProject.run.projectId = randomUUID();
    await expect(updateContentSchedule(db as never, actor, SCHEDULE, { payload: foreignProject }))
      .rejects.toMatchObject({ name: "ScheduleValidationError" });
    await expect(updateContentSchedule(db as never, actor, SCHEDULE, { payload: { topic: "raw legacy" } }))
      .rejects.toMatchObject({ name: "ScheduleValidationError" });
    const foreignItem = snapshot("content_release", {
      contentId: randomUUID(), versionId: VERSION, targetId: TARGET, operation: "rollback",
    });
    await expect(updateContentSchedule(db as never, actor, SCHEDULE, {
      kind: "content_release", itemId: ITEM, payload: foreignItem,
    })).rejects.toMatchObject({ name: "ScheduleValidationError" });
    expect(stored()).toBe(before);
    expect(stored()).toMatchObject({ kind: "content_produce", payload: snapshot(), itemId: ITEM });
  });

  it("builds one publish or rollback unit for release", () => {
    const release = occurrence({
      kind: "content_release",
      itemId: ITEM,
      payload: snapshot("content_release"),
    });
    const { run } = buildScheduledRun(release);
    expect(run.units).toHaveLength(1);
    expect(run.units[0]?.kind).toBe("content_rollback");
  });

  it("rejects unknown keys and project/item mismatches inside the frozen snapshot", () => {
    expect(() => buildScheduledRun(occurrence({ payload: { ...occurrence().payload, unexpected: true } })))
      .toThrowError(JobError);
    const wrongProject = snapshot();
    wrongProject.run.projectId = randomUUID();
    expect(() => buildScheduledRun(occurrence({ payload: wrongProject })))
      .toThrowError(JobError);
    const wrongItem = snapshot("content_release", {
      contentId: randomUUID(), versionId: VERSION, targetId: TARGET, operation: "rollback",
    });
    expect(() => buildScheduledRun(occurrence({
      kind: "content_release",
      itemId: ITEM,
      payload: wrongItem,
    }))).toThrowError(JobError);
  });
});

describe("schedule_tick handler", () => {
  it("claims before enqueue and links the durable real run", async () => {
    const deps = dependencies();
    const order: string[] = [];
    deps.claim.mockImplementation(async () => { order.push("claim"); return [occurrence()]; });
    deps.enqueue.mockImplementation(async () => { order.push("enqueue"); return { runId: RUN }; });
    deps.markEnqueued.mockImplementation(async () => { order.push("mark"); return true; });
    const { ctx } = context();
    await createSchedulerHandler(deps as SchedulerHandlerDeps).handle(ctx);
    expect(order).toEqual(["claim", "enqueue", "mark"]);
    expect(deps.enqueue.mock.calls[0]?.[0].run.manifest).toMatchObject({
      pipelinePlan: { templateId: "content_produce" },
    });
  });

  it("recovers transient enqueue failures without marking or dropping the occurrence", async () => {
    const deps = dependencies([occurrence({ failureCount: 1 })]);
    deps.enqueue.mockRejectedValue(new Error("temporary database failure"));
    const { ctx } = context();
    await expect(createSchedulerHandler(deps as SchedulerHandlerDeps).handle(ctx)).resolves.toMatchObject({ completeness: 1 });
    expect(deps.retry).toHaveBeenCalledWith(expect.objectContaining({
      occurrenceId: OCCURRENCE,
      retryAt: new Date("2026-11-26T10:01:00Z"),
    }));
    expect(deps.markEnqueued).not.toHaveBeenCalled();
    expect(deps.fail).not.toHaveBeenCalled();
  });

  it("permanently fails invalid scheduled payloads without enqueueing", async () => {
    const deps = dependencies([occurrence({ payload: { ...occurrence().payload, unknown: true } })]);
    const { ctx } = context();
    await createSchedulerHandler(deps as SchedulerHandlerDeps).handle(ctx);
    expect(deps.fail).toHaveBeenCalledWith(expect.objectContaining({ occurrenceId: OCCURRENCE }));
    expect(deps.enqueue).not.toHaveBeenCalled();
  });

  it("links the same run returned by an idempotent enqueue adapter on repeated ticks", async () => {
    const deps = dependencies();
    deps.markEnqueued.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const handler = createSchedulerHandler(deps as SchedulerHandlerDeps);
    await handler.handle(context().ctx);
    await handler.handle(context().ctx);
    expect(deps.enqueue.mock.calls.every(([input]) => {
      const plan = input.run.manifest?.pipelinePlan as { templateId?: string } | undefined;
      return plan?.templateId === "content_produce";
    })).toBe(true);
    expect(deps.markEnqueued.mock.calls.map(([input]) => input.runId)).toEqual([RUN, RUN]);
    expect(deps.retry).not.toHaveBeenCalled();
    expect(deps.fail).not.toHaveBeenCalled();
  });

  it("releases a claimed occurrence on cooperative cancellation", async () => {
    const deps = dependencies();
    const { ctx } = context();
    ctx.queue.isCancelRequested = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await expect(createSchedulerHandler(deps as SchedulerHandlerDeps).handle(ctx))
      .rejects.toMatchObject({ code: "cancelled" });
    expect(deps.retry).not.toHaveBeenCalled();
    expect(deps.enqueue).not.toHaveBeenCalled();
  });

  it("rejects strict-payload and cross-tenant ticks before claiming", async () => {
    const deps = dependencies();
    const handler = createSchedulerHandler(deps as SchedulerHandlerDeps);
    await expect(handler.handle(context({ workspaceId: WORKSPACE, extra: true }).ctx))
      .rejects.toMatchObject({ code: "validation" });
    await expect(handler.handle(context({ workspaceId: randomUUID() }).ctx))
      .rejects.toMatchObject({ code: "no_rights" });
    expect(deps.claim).not.toHaveBeenCalled();
  });

  it("does not enqueue again when the post-enqueue mark fails", async () => {
    const deps = dependencies();
    deps.markEnqueued.mockRejectedValue(new Error("mark database unavailable"));
    const { ctx } = context();
    await expect(createSchedulerHandler(deps as SchedulerHandlerDeps).handle(ctx)).resolves.toMatchObject({ completeness: 1 });
    expect(deps.enqueue).toHaveBeenCalledTimes(1);
    expect(deps.retry).not.toHaveBeenCalled();
    expect(deps.fail).not.toHaveBeenCalled();
  });
});
