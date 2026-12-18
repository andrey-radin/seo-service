import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OutboxConflictError,
  OutboxValidationError,
  ackNotificationOutbox,
  claimNotificationOutbox,
  enqueueNotificationOutbox,
  listFailedNotificationOutboxEvents,
  notificationRetryAt,
  retryNotificationOutbox,
  type NotificationOutboxRow,
} from "./outbox";

import type * as ClientModule from "../client";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const OTHER_WORKSPACE = "33333333-3333-4333-8333-333333333333";
const AGGREGATE = "44444444-4444-4444-8444-444444444444";
const EVENT = "55555555-5555-4555-8555-555555555555";

function eventRow(overrides: Partial<NotificationOutboxRow> = {}): NotificationOutboxRow {
  return {
    id: EVENT,
    workspaceId: WORKSPACE,
    eventType: "publication.published",
    aggregateType: "publication",
    aggregateId: AGGREGATE,
    dedupeKey: `publication.published:${AGGREGATE}`,
    payload: { a: 1, nested: { x: "y", z: true } },
    status: "pending",
    attempts: 0,
    availableAt: new Date("2026-11-26T10:00:00Z"),
    processedAt: null,
    error: null,
    createdAt: new Date("2026-11-26T10:00:00Z"),
    ...overrides,
  };
}

function fakeDatabase(initial: NotificationOutboxRow[] = []) {
  const rows = [...initial];
  const updates: Array<Record<string, unknown>> = [];
  const execute = vi.fn<(query: { queryChunks?: Array<string | { value?: unknown }> }) => Promise<{ rows: NotificationOutboxRow[] }>>(
    async () => ({ rows: [] }),
  );
  const db = {
    insert: () => ({
      values: (value: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const dedupeKey = String(value.dedupeKey);
            if (rows.some((row) => row.workspaceId === value.workspaceId && row.dedupeKey === dedupeKey)) return [];
            const row = eventRow({
              ...value,
              id: rows.length === 0 ? EVENT : `66666666-6666-4666-8666-${String(rows.length).padStart(12, "0")}`,
              availableAt: (value.availableAt as Date | undefined) ?? new Date(),
              createdAt: new Date(),
            } as Partial<NotificationOutboxRow>);
            rows.push(row);
            return [row];
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows.slice(0, 1),
          orderBy: () => ({ limit: async () => rows }),
        }),
      }),
    }),
    update: () => ({
      set: (value: Record<string, unknown>) => {
        updates.push(value);
        return {
          where: () => ({
            returning: async () => {
              if (!rows[0] || rows[0].status === "sent") return [];
              Object.assign(rows[0], value);
              return [{ id: rows[0].id }];
            },
          }),
        };
      },
    }),
    execute,
  };
  return { db: db as never, rows, updates, execute };
}

beforeEach(() => {
  scope.workspaceId = WORKSPACE;
});

describe("transactional outbox enqueue", () => {
  it("deduplicates canonical JSON and rejects reuse with a different event", async () => {
    const { db, rows } = fakeDatabase();
    const input = {
      workspaceId: WORKSPACE,
      eventType: "publication.published",
      aggregateType: "publication",
      aggregateId: AGGREGATE,
      dedupeKey: `publication.published:${AGGREGATE}`,
      payload: { nested: { x: "y", z: true }, a: 1 },
    };
    expect((await enqueueNotificationOutbox(db, input)).created).toBe(true);
    const duplicate = await enqueueNotificationOutbox(db, {
      ...input,
      payload: { a: 1, nested: { z: true, x: "y" } },
    });
    expect(duplicate.created).toBe(false);
    expect(rows).toHaveLength(1);
    await expect(enqueueNotificationOutbox(db, { ...input, payload: { a: 2 } }))
      .rejects.toThrow(OutboxConflictError);
  });

  it("rejects non-JSON, non-finite and oversized payloads before insert", async () => {
    const { db } = fakeDatabase();
    const input = {
      workspaceId: WORKSPACE,
      eventType: "test",
      aggregateType: "test",
      aggregateId: AGGREGATE,
      dedupeKey: "test",
      payload: {},
    };
    await expect(enqueueNotificationOutbox(db, { ...input, payload: { value: undefined } }))
      .rejects.toThrow(OutboxValidationError);
    await expect(enqueueNotificationOutbox(db, { ...input, payload: { value: Number.POSITIVE_INFINITY } }))
      .rejects.toThrow(OutboxValidationError);
    await expect(enqueueNotificationOutbox(db, { ...input, payload: { value: new Date() } }))
      .rejects.toThrow(OutboxValidationError);
    await expect(enqueueNotificationOutbox(db, { ...input, payload: { value: "x".repeat(64 * 1024) } }))
      .rejects.toThrow(OutboxValidationError);
  });

  it("fails closed on another tenant before invoking the database", async () => {
    const { db } = fakeDatabase();
    await expect(enqueueNotificationOutbox(db, {
      workspaceId: OTHER_WORKSPACE,
      eventType: "test",
      aggregateType: "test",
      aggregateId: AGGREGATE,
      dedupeKey: "test",
      payload: {},
    })).rejects.toThrow(OutboxValidationError);
    await expect(claimNotificationOutbox(db, { workspaceId: OTHER_WORKSPACE }))
      .rejects.toThrow(OutboxValidationError);
  });
});

describe("outbox claim, retry and acknowledgement policy", () => {
  it("claims in one SKIP LOCKED statement that also dead-letters exhausted leases", async () => {
    const { db, execute } = fakeDatabase([eventRow()]);
    execute.mockResolvedValueOnce({ rows: [eventRow({ status: "processing", attempts: 1 })] } as never);
    const claimed = await claimNotificationOutbox(db, {
      workspaceId: WORKSPACE,
      eventId: EVENT,
      now: new Date("2026-11-26T10:01:00Z"),
      leaseMs: 60_000,
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.attempts).toBe(1);
    const query = execute.mock.calls[0]?.[0] as { queryChunks?: Array<string | { value?: unknown }> };
    const text = (query.queryChunks ?? []).map((chunk) => typeof chunk === "string" ? chunk : String(chunk.value ?? "")).join("");
    expect(text).toContain("FOR UPDATE SKIP LOCKED");
    expect(text).toContain("n.attempts >=");
    expect(text).toContain("status = 'failed'");
    expect(text).toContain("attempts = n.attempts + 1");
  });

  it("uses capped backoff and permanently fails on the final attempt", async () => {
    const now = new Date("2026-11-26T10:00:00Z");
    expect(notificationRetryAt(now, 1).toISOString()).toBe("2026-11-26T10:00:30.000Z");
    expect(notificationRetryAt(now, 2).toISOString()).toBe("2026-11-26T10:01:00.000Z");
    expect(notificationRetryAt(now, 100).toISOString()).toBe("2026-11-26T10:15:00.000Z");
    expect(() => notificationRetryAt(now, 1, Number.NaN)).toThrow(OutboxValidationError);

    const transient = fakeDatabase([eventRow({ status: "processing", attempts: 2 })]);
    expect(await retryNotificationOutbox(transient.db, {
      workspaceId: WORKSPACE,
      eventId: EVENT,
      attempt: 2,
      error: new Error("temporary"),
      now,
    })).toBe("retry_scheduled");
    expect(transient.updates[0]).toMatchObject({ status: "pending", processedAt: null });

    const exhausted = fakeDatabase([eventRow({ status: "processing", attempts: 5 })]);
    expect(await retryNotificationOutbox(exhausted.db, {
      workspaceId: WORKSPACE,
      eventId: EVENT,
      attempt: 5,
      error: new Error("temporary"),
      now,
    })).toBe("dead");
    expect(exhausted.updates[0]).toMatchObject({ status: "failed", processedAt: now });

    const permanent = fakeDatabase([eventRow({ status: "processing", attempts: 1 })]);
    expect(await retryNotificationOutbox(permanent.db, {
      workspaceId: WORKSPACE,
      eventId: EVENT,
      attempt: 1,
      error: new Error("invalid recipient"),
      permanent: true,
    })).toBe("dead");
    expect(permanent.rows[0]?.status).toBe("failed");
  });

  it("acknowledges once and keeps failed events inspectable", async () => {
    const { db, rows } = fakeDatabase([eventRow({ status: "processing", attempts: 1 })]);
    expect(await ackNotificationOutbox(db, { workspaceId: WORKSPACE, eventId: EVENT, attempt: 1 })).toBe("acked");
    expect(rows[0]?.status).toBe("sent");
    expect(await ackNotificationOutbox(db, { workspaceId: WORKSPACE, eventId: EVENT, attempt: 1 })).toBe("already_sent");

    const failed = fakeDatabase([eventRow({ status: "failed", error: "permanent" })]);
    expect(await listFailedNotificationOutboxEvents(failed.db, { workspaceId: WORKSPACE })).toHaveLength(1);
  });
});
