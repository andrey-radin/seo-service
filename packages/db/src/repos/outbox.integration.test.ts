import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, notificationOutbox, workspaces, type DbHandle } from "../index";
import {
  OutboxConflictError,
  ackNotificationOutbox,
  claimNotificationOutbox,
  enqueueNotificationOutbox,
  retryNotificationOutbox,
} from "./outbox";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-26T10:00:00Z");

describe.skipIf(!DATABASE_URL)("notification outbox (PostgreSQL integration)", () => {
  let handle: DbHandle;
  let workspaceId: string;

  beforeAll(async () => {
    workspaceId = randomUUID();
    handle = createDb(DATABASE_URL!);
    await handle.withSystem(async () => {
      await handle.db.insert(workspaces).values({ id: workspaceId, name: "Outbox integration" });
    });
  }, 30_000);

  afterAll(async () => {
    if (!handle) return;
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.delete(notificationOutbox).where(eq(notificationOutbox.workspaceId, workspaceId));
    });
    await handle.withSystem(async () => {
      await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    });
    await handle.close();
  });

  it("deduplicates canonical payloads and rejects reuse of an identity for another event", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      const input = {
        workspaceId,
        eventType: "content.published",
        aggregateType: "publication",
        aggregateId: randomUUID(),
        dedupeKey: `canonical:${randomUUID()}`,
        payload: { a: 1, nested: { x: "y", z: true } },
        availableAt: NOW,
      };
      const first = await enqueueNotificationOutbox(handle.db, input);
      const duplicate = await enqueueNotificationOutbox(handle.db, {
        ...input,
        payload: { nested: { z: true, x: "y" }, a: 1 },
      });
      expect(first.created).toBe(true);
      expect(duplicate.created).toBe(false);
      expect(duplicate.event.id).toBe(first.event.id);
      await expect(enqueueNotificationOutbox(handle.db, { ...input, payload: { a: 2 } }))
        .rejects.toBeInstanceOf(OutboxConflictError);
    });
  });

  it("claims once, acknowledges the exact attempt and ignores duplicate callbacks", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      const inserted = await enqueueNotificationOutbox(handle.db, {
        workspaceId,
        eventType: "content.published",
        aggregateType: "publication",
        aggregateId: randomUUID(),
        dedupeKey: `claim:${randomUUID()}`,
        payload: {},
        availableAt: NOW,
      });
      const claimed = await claimNotificationOutbox(handle.db, {
        workspaceId,
        eventId: inserted.event.id,
        now: NOW,
        leaseMs: 60_000,
      });
      expect(claimed).toHaveLength(1);
      expect(claimed[0]).toMatchObject({ id: inserted.event.id, status: "processing", attempts: 1 });
      expect(await claimNotificationOutbox(handle.db, {
        workspaceId,
        eventId: inserted.event.id,
        now: new Date(NOW.getTime() + 1_000),
      })).toEqual([]);
      expect(await retryNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, attempt: 2, error: "stale callback", now: NOW,
      })).toBe("not_claimed");
      const [stillClaimed] = await handle.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, inserted.event.id));
      expect(stillClaimed).toMatchObject({ status: "processing", attempts: 1 });
      expect(await ackNotificationOutbox(handle.db, {
        workspaceId,
        eventId: inserted.event.id,
        attempt: 2,
        now: NOW,
      })).toBe("not_claimed");
      expect(await ackNotificationOutbox(handle.db, {
        workspaceId,
        eventId: inserted.event.id,
        attempt: 1,
        now: NOW,
      })).toBe("acked");
      expect(await ackNotificationOutbox(handle.db, {
        workspaceId,
        eventId: inserted.event.id,
        attempt: 1,
        now: NOW,
      })).toBe("already_sent");
    });
  });

  it("reclaims an expired lease with the same identity and dead-letters exhausted attempts", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      const inserted = await enqueueNotificationOutbox(handle.db, {
        workspaceId,
        eventType: "content.published",
        aggregateType: "publication",
        aggregateId: randomUUID(),
        dedupeKey: `lease:${randomUUID()}`,
        payload: {},
        availableAt: NOW,
      });
      const first = await claimNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, now: NOW, leaseMs: 30_000, maxAttempts: 2,
      });
      const recovered = await claimNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, now: new Date(NOW.getTime() + 30_000), leaseMs: 30_000, maxAttempts: 2,
      });
      expect(recovered[0]).toMatchObject({ id: first[0]?.id, dedupeKey: first[0]?.dedupeKey, attempts: 2 });
      const reclaimedAt = recovered[0]!.availableAt;
      expect(await retryNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, attempt: 1, error: "expired owner callback", now: new Date(NOW.getTime() + 30_000),
      })).toBe("not_claimed");
      expect(await ackNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, attempt: 1, now: new Date(NOW.getTime() + 30_000),
      })).toBe("not_claimed");
      const [stillReclaimed] = await handle.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, inserted.event.id));
      expect(stillReclaimed).toMatchObject({ status: "processing", attempts: 2 });
      expect(new Date(stillReclaimed!.availableAt).getTime()).toBe(new Date(reclaimedAt).getTime());
      expect(stillReclaimed?.error).toBeNull();
      expect(await claimNotificationOutbox(handle.db, {
        workspaceId, eventId: inserted.event.id, now: new Date(NOW.getTime() + 60_000), maxAttempts: 2,
      })).toEqual([]);
      const [dead] = await handle.db.select().from(notificationOutbox).where(eq(notificationOutbox.id, inserted.event.id));
      expect(dead).toMatchObject({ status: "failed", attempts: 2 });
    });
  });
});
