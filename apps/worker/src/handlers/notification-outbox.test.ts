import { randomUUID } from "node:crypto";
import { JobError } from "@seo/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createNotificationOutboxHandler,
  processNotificationOutboxTick,
  type NotificationOutboxEvent,
  type NotificationOutboxHandlerDeps,
} from "./notification-outbox";
import { createTestContext } from "./test-support";
import { silentLogger } from "../logger";

import type * as DbModule from "@seo/db";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("@seo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const EVENT = "55555555-5555-4555-8555-555555555555";
const AGGREGATE = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-26T10:00:00Z");

function event(overrides: Partial<NotificationOutboxEvent> = {}): NotificationOutboxEvent {
  return {
    id: EVENT,
    workspaceId: WORKSPACE,
    eventType: "publication.published",
    aggregateType: "publication",
    aggregateId: AGGREGATE,
    dedupeKey: `publication.published:${AGGREGATE}`,
    payload: { publicationId: AGGREGATE },
    status: "processing",
    attempts: 1,
    availableAt: new Date("2026-11-26T10:05:00Z"),
    processedAt: null,
    error: null,
    createdAt: NOW,
    ...overrides,
  };
}

function dependencies(claimed: NotificationOutboxEvent[] = [event()]) {
  return {
    outbox: {
      claim: vi.fn<NotificationOutboxHandlerDeps["outbox"]["claim"]>(async () => claimed),
      ack: vi.fn<NotificationOutboxHandlerDeps["outbox"]["ack"]>(async () => "acked"),
      retry: vi.fn<NotificationOutboxHandlerDeps["outbox"]["retry"]>(async () => "retry_scheduled"),
    },
    deliver: vi.fn<NotificationOutboxHandlerDeps["deliver"]>(async () => undefined),
    now: () => NOW,
  };
}

function context(payload: Record<string, unknown> = { workspaceId: WORKSPACE, eventId: EVENT }) {
  const result = createTestContext({ kind: "notification_deliver", payload });
  result.ctx.queue.getWorkspaceId = vi.fn(async () => WORKSPACE);
  return result;
}

beforeEach(() => {
  scope.workspaceId = WORKSPACE;
});

describe("notification_deliver handler", () => {
  it("claims, delivers and acknowledges in order", async () => {
    const deps = dependencies();
    const order: string[] = [];
    deps.outbox.claim.mockImplementation(async () => { order.push("claim"); return [event()]; });
    deps.deliver.mockImplementation(async () => { order.push("deliver"); });
    deps.outbox.ack.mockImplementation(async () => { order.push("ack"); return "acked"; });
    await createNotificationOutboxHandler(deps as NotificationOutboxHandlerDeps).handle(context().ctx);
    expect(order).toEqual(["claim", "deliver", "ack"]);
    expect(deps.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: EVENT }), { signal: expect.any(AbortSignal) });
    expect(deps.outbox.ack).toHaveBeenCalledWith({ workspaceId: WORKSPACE, eventId: EVENT, attempt: 1 });
  });

  it("makes duplicate callbacks harmless when the event is no longer claimable", async () => {
    const deps = dependencies([]);
    await createNotificationOutboxHandler(deps as NotificationOutboxHandlerDeps).handle(context().ctx);
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(deps.outbox.ack).not.toHaveBeenCalled();
  });

  it("persists transient retry and resolves the queue job instead of dropping the event", async () => {
    const deps = dependencies();
    deps.deliver.mockRejectedValue(new Error("smtp timeout"));
    await expect(createNotificationOutboxHandler(deps as NotificationOutboxHandlerDeps).handle(context().ctx))
      .resolves.toMatchObject({ completeness: 1 });
    expect(deps.outbox.retry).toHaveBeenCalledWith(expect.objectContaining({
      eventId: EVENT,
      attempt: 1,
      permanent: false,
      maxAttempts: 5,
    }));
    expect(deps.outbox.ack).not.toHaveBeenCalled();
  });

  it("dead-letters permanent delivery errors and exhausted attempts", async () => {
    const permanent = dependencies([event({ attempts: 1 })]);
    permanent.deliver.mockRejectedValue(Object.assign(new Error("invalid recipient"), { name: "PermanentNotificationError" }));
    permanent.outbox.retry.mockResolvedValue("dead");
    await createNotificationOutboxHandler(permanent as NotificationOutboxHandlerDeps).handle(context().ctx);
    expect(permanent.outbox.retry).toHaveBeenCalledWith(expect.objectContaining({ permanent: true }));

    const exhausted = dependencies([event({ attempts: 5 })]);
    exhausted.deliver.mockRejectedValue(new Error("still unavailable"));
    exhausted.outbox.retry.mockResolvedValue("dead");
    await createNotificationOutboxHandler(exhausted as NotificationOutboxHandlerDeps).handle(context().ctx);
    expect(exhausted.outbox.retry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 5, permanent: false }));
  });

  it("releases the lease and fails the queue callback on cancellation", async () => {
    const deps = dependencies();
    const { ctx, controller } = context();
    deps.deliver.mockImplementation(async () => { controller.abort(); throw new Error("aborted"); });
    await expect(createNotificationOutboxHandler(deps as NotificationOutboxHandlerDeps).handle(ctx))
      .rejects.toMatchObject({ code: "cancelled" });
    expect(deps.outbox.retry).toHaveBeenCalledWith(expect.objectContaining({ eventId: EVENT, attempt: 1 }));
    expect(deps.outbox.ack).not.toHaveBeenCalled();
  });

  it("does not steal a newer lease when ack or retry loses the race", async () => {
    const ack = dependencies();
    ack.outbox.ack.mockResolvedValue("not_claimed");
    await expect(createNotificationOutboxHandler(ack as NotificationOutboxHandlerDeps).handle(context().ctx))
      .resolves.toMatchObject({ completeness: 1 });

    const retry = dependencies();
    retry.deliver.mockRejectedValue(new Error("timeout"));
    retry.outbox.retry.mockResolvedValue("not_claimed");
    await expect(createNotificationOutboxHandler(retry as NotificationOutboxHandlerDeps).handle(context().ctx))
      .resolves.toMatchObject({ completeness: 1 });
  });

  it("rejects malformed and cross-tenant payloads before claiming", async () => {
    const deps = dependencies();
    const handler = createNotificationOutboxHandler(deps as NotificationOutboxHandlerDeps);
    await expect(handler.handle(context({ workspaceId: WORKSPACE, eventId: EVENT, extra: true }).ctx))
      .rejects.toMatchObject({ code: "validation" });
    await expect(handler.handle(context({ workspaceId: randomUUID(), eventId: EVENT }).ctx))
      .rejects.toMatchObject({ code: "no_rights" });
    expect(deps.outbox.claim).not.toHaveBeenCalled();
  });

  it("continues a maintenance batch after transient and permanent delivery failures", async () => {
    const second = "66666666-6666-4666-8666-666666666666";
    const third = "77777777-7777-4777-8777-777777777777";
    const deps = dependencies([
      event(),
      event({ id: second, dedupeKey: `event:${second}` }),
      event({ id: third, dedupeKey: `event:${third}` }),
    ]);
    deps.deliver.mockImplementation(async (delivered) => {
      if (delivered.id === EVENT) throw new Error("temporary failure");
      if (delivered.id === third) throw new Error("invalid recipient");
    });
    deps.outbox.retry.mockResolvedValueOnce("retry_scheduled").mockResolvedValueOnce("dead");
    const result = await processNotificationOutboxTick(deps, {
      workspaceId: WORKSPACE,
      now: NOW,
      signal: new AbortController().signal,
      isCancelled: () => false,
      log: silentLogger,
      limit: 25,
    });
    expect(result).toEqual({ claimed: 3, delivered: 1, retried: 1, dead: 1 });
    expect(deps.outbox.claim).toHaveBeenCalledWith({ workspaceId: WORKSPACE, now: NOW, limit: 25, maxAttempts: 5 });
    expect(deps.outbox.ack).toHaveBeenCalledTimes(1);
    expect(deps.outbox.ack).toHaveBeenCalledWith({ workspaceId: WORKSPACE, eventId: second, attempt: 1 });
    expect(deps.deliver.mock.calls.map(([delivered]) => delivered.id)).toEqual([EVENT, second, third]);
    expect(deps.outbox.retry).toHaveBeenCalledTimes(2);
  });

  it("fails closed if a claim returns another tenant or non-processing event", async () => {
    const foreign = dependencies([event({ workspaceId: randomUUID() })]);
    await expect(createNotificationOutboxHandler(foreign as NotificationOutboxHandlerDeps).handle(context().ctx))
      .rejects.toMatchObject({ code: "provider_error" });
    expect(foreign.deliver).not.toHaveBeenCalled();

    const sent = dependencies([event({ status: "sent" })]);
    await expect(createNotificationOutboxHandler(sent as NotificationOutboxHandlerDeps).handle(context().ctx))
      .rejects.toBeInstanceOf(JobError);
    expect(sent.deliver).not.toHaveBeenCalled();
  });
});
