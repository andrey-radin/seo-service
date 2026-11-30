import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { contentItems, notifications, publications } from "../schema/index";
import { PermanentNotificationError, type NotificationOutboxRow } from "./outbox";
import { deliverPublicationNotification, publicationNotificationContent } from "./notification-delivery";

const emit = vi.hoisted(() => vi.fn());
vi.mock("./notifications", () => ({ emitNotification: emit }));

import type * as ClientModule from "../client";

const scope = vi.hoisted(() => ({ workspaceId: "" }));
vi.mock("../client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  currentWorkspaceId: () => scope.workspaceId || null,
}));

const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const ITEM = "55555555-5555-4555-8555-555555555555";
const VERSION = "66666666-6666-4666-8666-666666666666";
const TARGET = "77777777-7777-4777-8777-777777777777";
const PUBLICATION = "88888888-8888-4888-8888-888888888888";
const EVENT = "99999999-9999-4999-8999-999999999999";
const NOTIFICATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { itemId: ITEM, versionId: VERSION, targetId: TARGET, liveUrl: "https://site.test/article", ...overrides };
}

function event(overrides: Partial<NotificationOutboxRow> = {}): NotificationOutboxRow {
  return {
    id: EVENT,
    workspaceId: WORKSPACE,
    eventType: "content.published",
    aggregateType: "publication",
    aggregateId: PUBLICATION,
    dedupeKey: `content.published:${PUBLICATION}`,
    payload: payload(),
    status: "processing",
    attempts: 1,
    availableAt: new Date("2026-11-26T10:00:00Z"),
    processedAt: null,
    error: null,
    createdAt: new Date("2026-11-26T10:00:00Z"),
    ...overrides,
  };
}

function fakeDatabase(options: {
  publication?: Record<string, unknown> | null;
  item?: Record<string, unknown> | null;
} = {}) {
  const publicationRows = [options.publication === undefined ? {
    id: PUBLICATION,
    workspaceId: WORKSPACE,
    itemId: ITEM,
    versionId: VERSION,
    targetId: TARGET,
    requestedBy: USER,
    operation: "publish",
  } : options.publication].filter((row): row is Record<string, unknown> => row !== null);
  const itemRows = [options.item === undefined ? {
    id: ITEM,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
  } : options.item].filter((row): row is Record<string, unknown> => row !== null);
  const notificationRows: Array<{ id: string; userId: string; dedupeKey: string }> = [];
  const locks: string[] = [];
  let transactions = 0;
  const db = {
    async transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
      transactions += 1;
      return operation(db as unknown as Database);
    },
    select() {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          const rows = name === getTableName(publications) ? publicationRows
            : name === getTableName(contentItems) ? itemRows
              : name === getTableName(notifications) ? notificationRows : [];
          return {
            where: () => ({
              limit: () => Object.assign([...rows], {
                for: (mode: string) => { locks.push(`${name}:${mode}`); return [...rows]; },
              }),
            }),
          };
        },
      };
    },
  };
  return { db: db as unknown as Database, notificationRows, locks, transactions: () => transactions };
}

beforeEach(() => {
  scope.workspaceId = WORKSPACE;
  emit.mockReset();
  emit.mockImplementation(async () => ({ id: NOTIFICATION }));
});

describe("publication notification content", () => {
  it("maps publication lifecycle events to actionable Russian UI notifications", () => {
    expect(publicationNotificationContent({ eventType: "content.published", payload: payload() })).toEqual({
      kind: "content.published",
      severity: "info",
      titleRu: "Статья опубликована",
      bodyRu: "Live-версия подтверждена: https://site.test/article",
      actionRequired: false,
    });
    expect(publicationNotificationContent({ eventType: "content.rolled_back", payload: payload() })).toMatchObject({
      severity: "warning",
      actionRequired: false,
    });
    expect(publicationNotificationContent({
      eventType: "content.publication_failed",
      payload: payload({ liveUrl: undefined, error: "GitHub rejected the token" }),
    })).toMatchObject({ severity: "critical", bodyRu: "GitHub rejected the token", actionRequired: true });
  });

  it("rejects unknown events, missing identifiers, extra fields and unsafe URLs", () => {
    expect(() => publicationNotificationContent({ eventType: "publication.published", payload: payload() }))
      .toThrow(PermanentNotificationError);
    expect(() => publicationNotificationContent({ eventType: "content.published", payload: { ...payload(), itemId: "bad" } }))
      .toThrow(PermanentNotificationError);
    expect(() => publicationNotificationContent({ eventType: "content.published", payload: { ...payload(), secret: "x" } }))
      .toThrow(PermanentNotificationError);
    expect(() => publicationNotificationContent({ eventType: "content.published", payload: payload({ liveUrl: "https://user:pass@site.test/a" }) }))
      .toThrow(PermanentNotificationError);
    expect(() => publicationNotificationContent({ eventType: "content.published", payload: payload({ liveUrl: undefined }) }))
      .toThrow(PermanentNotificationError);
  });
});

describe("publication notification delivery", () => {
  it("locks the aggregate and persists the outbox identity as the notification dedupe key", async () => {
    const fake = fakeDatabase();
    const result = await deliverPublicationNotification(fake.db, event(), { signal: new AbortController().signal });
    expect(result).toEqual({ notificationId: NOTIFICATION, delivered: true });
    expect(fake.locks).toContain("publications:update");
    expect(emit).toHaveBeenCalledWith(fake.db, expect.objectContaining({
      userId: USER,
      projectId: PROJECT,
      kind: "content.published",
      entityType: "publication",
      entityId: PUBLICATION,
      deliveryDedupeKey: "content.published:88888888-8888-4888-8888-888888888888",
    }));
  });

  it("delivers a failed rollback notification for a rollback publication", async () => {
    const fake = fakeDatabase({ publication: {
      id: PUBLICATION,
      workspaceId: WORKSPACE,
      itemId: ITEM,
      versionId: VERSION,
      targetId: TARGET,
      requestedBy: USER,
      operation: "rollback",
    } });
    const result = await deliverPublicationNotification(fake.db, event({
      eventType: "content.publication_failed",
      dedupeKey: `content.publication_failed:${PUBLICATION}:attempt`,
      payload: payload({ liveUrl: undefined, error: "Rollback verification failed" }),
    }), { signal: new AbortController().signal });

    expect(result).toEqual({ notificationId: NOTIFICATION, delivered: true });
    expect(emit).toHaveBeenCalledWith(fake.db, expect.objectContaining({ kind: "content.publication_failed" }));
  });

  it("does not create a second notification when the same outbox event is redelivered", async () => {
    const fake = fakeDatabase();
    emit.mockImplementation(async (input: { userId: string; deliveryDedupeKey: string }) => {
      if (fake.notificationRows.some((row) => row.userId === input.userId && row.dedupeKey === input.deliveryDedupeKey)) return null;
      fake.notificationRows.push({ id: NOTIFICATION, userId: input.userId, dedupeKey: input.deliveryDedupeKey });
      return { id: NOTIFICATION };
    });
    expect(await deliverPublicationNotification(fake.db, event(), { signal: new AbortController().signal }))
      .toEqual({ notificationId: NOTIFICATION, delivered: true });
    expect(await deliverPublicationNotification(fake.db, event(), { signal: new AbortController().signal }))
      .toEqual({ notificationId: NOTIFICATION, delivered: false });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(fake.notificationRows).toHaveLength(1);
  });

  it("fails before side effects on cancellation, foreign scope, aggregate mismatch or missing item", async () => {
    const controller = new AbortController();
    controller.abort();
    const cancelled = fakeDatabase();
    await expect(deliverPublicationNotification(cancelled.db, event(), { signal: controller.signal })).rejects.toThrow();
    expect(emit).not.toHaveBeenCalled();
    expect(cancelled.transactions()).toBe(0);
    expect(cancelled.locks).toEqual([]);

    scope.workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const foreign = fakeDatabase();
    await expect(deliverPublicationNotification(foreign.db, event(), { signal: new AbortController().signal }))
      .rejects.toThrow("matching workspace scope");
    expect(emit).not.toHaveBeenCalled();
    expect(foreign.transactions()).toBe(0);

    scope.workspaceId = WORKSPACE;
    const wrongAggregate = fakeDatabase();
    await expect(deliverPublicationNotification(wrongAggregate.db, event({ aggregateType: "content_item" }), {
      signal: new AbortController().signal,
    })).rejects.toThrow("Only publication outbox aggregates");
    expect(wrongAggregate.transactions()).toBe(0);
    expect(emit).not.toHaveBeenCalled();

    const mismatch = fakeDatabase({ publication: {
      id: PUBLICATION, workspaceId: WORKSPACE, itemId: ITEM, versionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      targetId: TARGET, requestedBy: USER, operation: "publish",
    } });
    await expect(deliverPublicationNotification(mismatch.db, event(), { signal: new AbortController().signal }))
      .rejects.toThrow("payload does not match");
    expect(emit).not.toHaveBeenCalled();

    const missing = fakeDatabase({ item: null });
    await expect(deliverPublicationNotification(missing.db, event(), { signal: new AbortController().signal }))
      .rejects.toThrow("item no longer exists");
    expect(emit).not.toHaveBeenCalled();
  });
});
