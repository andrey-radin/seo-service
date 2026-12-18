import { afterEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "./logger";
import { runServiceMaintenance, startServiceMaintenance, type ServiceMaintenanceDeps } from "./maintenance";
import type { NotificationOutboxHandlerDeps } from "./handlers/notification-outbox";
import type { SchedulerHandlerDeps } from "./handlers/scheduler";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-26T10:00:00Z");

function dependencies(workspaceIds = [A, B]): ServiceMaintenanceDeps & { scopes: string[] } {
  const scopes: string[] = [];
  const scheduler: SchedulerHandlerDeps = {
    claim: vi.fn<SchedulerHandlerDeps["claim"]>(async () => []),
    enqueue: vi.fn<SchedulerHandlerDeps["enqueue"]>(async () => ({ runId: "33333333-3333-4333-8333-333333333333" })),
    markEnqueued: vi.fn<SchedulerHandlerDeps["markEnqueued"]>(async () => true),
    retry: vi.fn<SchedulerHandlerDeps["retry"]>(async () => true),
    fail: vi.fn<SchedulerHandlerDeps["fail"]>(async () => true),
  };
  const outbox: NotificationOutboxHandlerDeps = {
    outbox: {
      claim: vi.fn<NotificationOutboxHandlerDeps["outbox"]["claim"]>(async () => []),
      ack: vi.fn<NotificationOutboxHandlerDeps["outbox"]["ack"]>(async () => "acked"),
      retry: vi.fn<NotificationOutboxHandlerDeps["outbox"]["retry"]>(async () => "retry_scheduled"),
    },
    deliver: vi.fn(async () => undefined),
  };
  const select = {
    from: () => select,
    orderBy: async () => workspaceIds.map((id) => ({ id })),
  };
  return {
    scopes,
    handle: {
      db: { select: () => select },
      withSystem: async <T>(operation: () => Promise<T>): Promise<T> => {
        scopes.push("system");
        return operation();
      },
      withWorkspace: async <T>(workspaceId: string, operation: () => Promise<T>): Promise<T> => {
        scopes.push(workspaceId);
        return operation();
      },
    } as unknown as ServiceMaintenanceDeps["handle"],
    scheduler,
    outbox,
    log: silentLogger,
    now: () => NOW,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("service maintenance", () => {
  it("lists workspaces in system scope and processes each one in its tenant scope", async () => {
    const deps = dependencies();
    const order: string[] = [];
    deps.scheduler.claim = vi.fn<SchedulerHandlerDeps["claim"]>(async ({ workspaceId }) => {
      order.push(`schedule:${workspaceId}`);
      return [];
    });
    deps.outbox.outbox.claim = vi.fn<NotificationOutboxHandlerDeps["outbox"]["claim"]>(async ({ workspaceId }) => {
      order.push(`outbox:${workspaceId}`);
      return [];
    });
    const result = await runServiceMaintenance(deps);
    expect(result).toEqual({
      workspaces: 2,
      schedules: { claimed: 0, enqueued: 0, failed: 0 },
      notifications: { claimed: 0, delivered: 0, retried: 0, dead: 0 },
      failures: 0,
    });
    expect(deps.scopes).toEqual(["system", A, B]);
    expect(order).toEqual([`schedule:${A}`, `outbox:${A}`, `schedule:${B}`, `outbox:${B}`]);
    expect(deps.scheduler.claim).toHaveBeenNthCalledWith(1, { workspaceId: A, now: NOW, limit: 100 });
    expect(deps.scheduler.claim).toHaveBeenNthCalledWith(2, { workspaceId: B, now: NOW, limit: 100 });
    expect(deps.outbox.outbox.claim).toHaveBeenNthCalledWith(1, { workspaceId: A, now: NOW, limit: 100, maxAttempts: 5 });
  });

  it("continues with notifications and later workspaces after scheduler or workspace failures", async () => {
    const C = "55555555-5555-4555-8555-555555555555";
    const deps = dependencies([A, B, C]);
    deps.scheduler.claim = vi.fn<SchedulerHandlerDeps["claim"]>(async ({ workspaceId }) => {
      if (workspaceId === A) throw new Error("schedule database unavailable");
      return [];
    });
    deps.handle.withWorkspace = (async <T>(workspaceId: string, operation: () => Promise<T>): Promise<T> => {
      deps.scopes.push(workspaceId);
      if (workspaceId === B) throw new Error("tenant connection unavailable");
      return operation();
    }) as ServiceMaintenanceDeps["handle"]["withWorkspace"];
    const result = await runServiceMaintenance(deps);
    expect(deps.outbox.outbox.claim).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: A }));
    expect(deps.scheduler.claim).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: C }));
    expect(deps.outbox.outbox.claim).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: C }));
    expect(result).toMatchObject({ workspaces: 2, failures: 2 });
  });

  it("stops visiting workspaces when aborted", async () => {
    const deps = dependencies([A, B]);
    const controller = new AbortController();
    deps.scheduler.claim = vi.fn<SchedulerHandlerDeps["claim"]>(async () => {
      controller.abort();
      throw new Error("cancelled");
    });
    const result = await runServiceMaintenance(deps, { signal: controller.signal });
    expect(result.workspaces).toBe(0);
    expect(deps.scopes).toEqual(["system", A]);
    expect(deps.outbox.outbox.claim).not.toHaveBeenCalled();
  });
});

describe("maintenance timer", () => {
  it("does not overlap ticks and stop waits for the active tick", async () => {
    vi.useFakeTimers();
    const deps = dependencies([A]);
    let systemCalls = 0;
    let releaseFirst!: () => void;
    const firstPending = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let releaseSecond!: () => void;
    const secondPending = new Promise<void>((resolve) => { releaseSecond = resolve; });
    deps.handle.withSystem = vi.fn(async () => {
      systemCalls += 1;
      if (systemCalls === 1) await firstPending;
      if (systemCalls === 2) await secondPending;
      return [{ id: A }];
    }) as unknown as ServiceMaintenanceDeps["handle"]["withSystem"];
    const stop = startServiceMaintenance(deps, { intervalMs: 1_000 });
    expect(deps.handle.withSystem).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(deps.handle.withSystem).toHaveBeenCalledTimes(1);
    releaseFirst();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deps.handle.withSystem).toHaveBeenCalledTimes(2);

    let finished = false;
    const stopping = stop().then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(false);
    releaseSecond();
    await stopping;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(deps.handle.withSystem).toHaveBeenCalledTimes(2);
  });

  it("propagates external abort into the active tick", async () => {
    vi.useFakeTimers();
    const deps = dependencies([A]);
    const controller = new AbortController();
    const observed: AbortSignal[] = [];
    // Observe the timer signal through the injected delivery boundary.
    deps.outbox.deliver = vi.fn(async (_event, context) => { observed.push(context.signal); });
    deps.outbox.outbox.claim = vi.fn<NotificationOutboxHandlerDeps["outbox"]["claim"]>(async () => [{
      id: "33333333-3333-4333-8333-333333333333",
      workspaceId: A,
      eventType: "test",
      aggregateType: "test",
      aggregateId: "44444444-4444-4444-8444-444444444444",
      dedupeKey: "test",
      payload: {},
      status: "processing",
      attempts: 1,
      availableAt: NOW,
      processedAt: null,
      error: null,
      createdAt: NOW,
    }]);
    const stop = startServiceMaintenance(deps, { signal: controller.signal, intervalMs: 1_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(observed).toHaveLength(1);
    expect(observed[0]?.aborted).toBe(false);
    controller.abort();
    await stop();
    expect(observed[0]?.aborted).toBe(true);
  });
});
