import { getTableName } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { contentItems, notificationOutbox, notificationRules, notifications, publications, users } from "../schema/index";
import type { NotificationOutboxRow } from "./outbox";
import { deliverPublicationNotification } from "./notification-delivery";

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
const OTHER_PUBLICATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_USER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const EVENT = "99999999-9999-4999-8999-999999999999";
const PADDED_EVENT_KEY = ` content.published:${PUBLICATION} `;
const TRIMMED_EVENT_KEY = `content.published:${PUBLICATION}`;

function params(value: unknown): unknown[] {
  const walk = (entry: unknown): unknown[] => {
    if (Array.isArray(entry)) return entry.flatMap(walk);
    if (entry && typeof entry === "object" && "queryChunks" in entry) return walk(entry.queryChunks);
    if (entry && typeof entry === "object" && "value" in entry && entry.constructor?.name === "Param") return [entry.value];
    // Drizzle inlines primitive bind values directly into queryChunks.
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") return [entry];
    return [];
  };
  return walk(value);
}

function conditionText(value: unknown): string {
  if (Array.isArray(value)) return value.map(conditionText).join("");
  if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    if (Array.isArray(entry.queryChunks)) return conditionText(entry.queryChunks);
    if (entry.constructor?.name === "StringChunk") return (entry.value as string[]).join("");
    return "";
  }
  return typeof value === "string" ? value : "";
}

function conditionColumns(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(conditionColumns);
  if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    if (Array.isArray(entry.queryChunks)) return conditionColumns(entry.queryChunks);
    if (typeof entry.name === "string" && entry.table) return [entry.name];
  }
  return [];
}

function camel(name: string): string {
  return name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

function matchesNotificationCondition(condition: unknown, row: Record<string, unknown>): boolean {
  const columns = conditionColumns(condition).map(camel);
  const values = params(condition);
  if (columns.length !== values.length || columns.length === 0) {
    throw new Error("Unsupported notification predicate in fake");
  }
  const comparisons = columns.map((column, index) => row[column] === values[index]);
  return conditionText(condition).includes(" or ") ? comparisons.some(Boolean) : comparisons.every(Boolean);
}

/** Predicate-aware fake retaining the real emitNotification implementation. */
function fakeDatabase() {
  const publication = {
    id: PUBLICATION, workspaceId: WORKSPACE, itemId: ITEM, versionId: VERSION,
    targetId: TARGET, requestedBy: USER, operation: "publish",
  };
  const item = { id: ITEM, workspaceId: WORKSPACE, projectId: PROJECT };
  const rows: Array<Record<string, unknown>> = [
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      userId: USER,
      dedupKey: `content.published:${OTHER_PUBLICATION}`,
    },
    {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      userId: OTHER_USER,
      dedupKey: PADDED_EVENT_KEY,
    },
    {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      userId: USER,
      dedupKey: TRIMMED_EVENT_KEY,
    },
  ];
  const notify: unknown[] = [];
  let sequence = 0;
  const db = {
    async transaction<T>(operation: (tx: Database) => Promise<T>): Promise<T> {
      return operation(db as unknown as Database);
    },
    select(selection?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          const name = getTableName(table as never);
          return {
            where(condition: unknown) {
              return {
                limit: () => {
                  const matched = (name === getTableName(users) ? [{ workspaceId: WORKSPACE }]
                    : name === getTableName(notificationRules) ? []
                      : name === getTableName(publications) ? [publication]
                        : name === getTableName(contentItems) ? [item]
                          : name === getTableName(notifications) ? rows.filter((row) =>
                            matchesNotificationCondition(condition, row)) : []).map((row) =>
                            selection ? Object.fromEntries(Object.keys(selection).map((key) => [key, (row as Record<string, unknown>)[key]])) : row);
                  return Object.assign(matched, { for: () => [publication] });
                },
              };
            },
          };
        },
      };
    },
    insert(table: unknown) {
      const name = getTableName(table as never);
      if (name === getTableName(notificationOutbox)) {
        return {
          values(value: Record<string, unknown>) {
            return {
              onConflictDoNothing() {
                return {
                  async returning() {
                    sequence += 1;
                    return [{
                      id: `ffffffff-ffff-4fff-8fff-${String(sequence).padStart(12, "0")}`,
                      status: "pending",
                      attempts: 0,
                      ...value,
                    }];
                  },
                };
              },
            };
          },
        };
      }
      if (name !== getTableName(notifications)) throw new Error("Unexpected insert target");
      return {
        values(value: Record<string, unknown>) {
          return {
            async returning() {
              sequence += 1;
              const row = {
                id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(sequence).padStart(12, "0")}`,
                readAt: null,
                createdAt: new Date("2026-11-26T10:00:00Z"),
                ...value,
              };
              rows.push(row);
              return [row];
            },
          };
        },
      };
    },
    async execute(query: unknown) { notify.push(query); return { rows: [] }; },
  };
  return { db: db as unknown as Database, rows, notify };
}

const event: NotificationOutboxRow = {
  id: EVENT,
  workspaceId: WORKSPACE,
  eventType: "content.published",
  aggregateType: "publication",
  aggregateId: PUBLICATION,
  dedupeKey: PADDED_EVENT_KEY,
  payload: { itemId: ITEM, versionId: VERSION, targetId: TARGET, liveUrl: "https://site.test/article" },
  status: "processing",
  attempts: 1,
  availableAt: new Date("2026-11-26T10:00:00Z"),
  processedAt: null,
  error: null,
  createdAt: new Date("2026-11-26T10:00:00Z"),
};

describe("publication notification idempotency with real emitNotification", () => {
  it("persists the outbox identity and emits one UI notification across redelivery", async () => {
    scope.workspaceId = WORKSPACE;
    const fake = fakeDatabase();
    const first = await deliverPublicationNotification(fake.db, event, { signal: new AbortController().signal });
    const second = await deliverPublicationNotification(fake.db, event, { signal: new AbortController().signal });
    expect(first.delivered).toBe(true);
    expect(second).toEqual({ notificationId: first.notificationId, delivered: false });
    expect(fake.rows).toHaveLength(4);
    const deliveredRows = fake.rows.filter((row) =>
      row.userId === USER && row.dedupKey === event.dedupeKey);
    expect(deliveredRows).toHaveLength(1);
    expect(deliveredRows[0]).toMatchObject({
      userId: USER,
      kind: "content.published",
      dedupKey: event.dedupeKey,
    });
    expect(fake.notify).toHaveLength(1);
  });
});
