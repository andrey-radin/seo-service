import { sql } from "drizzle-orm";
import type * as PgModule from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, currentWorkspaceId } from "./client";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

const pgDouble = vi.hoisted(() => {
  const state = {
    commands: [] as Array<{ text: string; params: unknown[] }>,
    releases: [] as Array<Error | undefined>,
    value: "initial",
    committedValue: undefined as string | undefined,
    workspaceId: null as string | null,
    active: 0,
    maxActive: 0,
  };
  const snapshots: Array<{ value: string; workspaceId: string | null }> = [];

  function snapshot(): { value: string; workspaceId: string | null } {
    return { value: state.value, workspaceId: state.workspaceId };
  }

  function restore(value: { value: string; workspaceId: string | null }): void {
    state.value = value.value;
    state.workspaceId = value.workspaceId;
  }

  class FakeClient {
    async query(query: string | { text: string }, params: unknown[] = []): Promise<{ rows: unknown[] }> {
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        // Уступаем микротаску: без сериализации параллельные вызовы
        // накладываются (maxActive > 1), как в живом pg-клиенте.
        await Promise.resolve();
        const text = (typeof query === "string" ? query : query.text).replace(/\s+/g, " ").trim().toLowerCase();
        state.commands.push({ text, params });
        if (text === "begin") {
          snapshots.push(snapshot());
        } else if (text === "commit") {
          snapshots.length = 0;
          state.committedValue = state.value;
        } else if (text === "rollback") {
          const before = snapshots.pop();
          if (before) restore(before);
        } else if (text.startsWith("savepoint ")) {
          snapshots.push(snapshot());
        } else if (text.startsWith("release savepoint ")) {
          snapshots.pop();
        } else if (text.startsWith("rollback to savepoint ")) {
          const before = snapshots.at(-1);
          if (before) restore(before);
        } else if (text.startsWith("select set_config('app.test_value'")) {
          state.value = String(params[0]);
        } else if (text.startsWith("select set_config('app.workspace_id'")) {
          state.workspaceId = String(params[0]);
        } else if (text === "reset app.workspace_id") {
          state.workspaceId = null;
        }
        return { rows: [] };
      } finally {
        state.active -= 1;
      }
    }

    release(error?: Error): void {
      state.releases.push(error);
    }
  }

  class FakePool {
    readonly client = new FakeClient();
    async connect(): Promise<FakeClient> {
      return this.client;
    }
    async end(): Promise<void> {}
  }

  function reset(): void {
    state.commands.length = 0;
    state.releases.length = 0;
    state.value = "initial";
    state.committedValue = undefined;
    state.workspaceId = null;
    state.active = 0;
    state.maxActive = 0;
    snapshots.length = 0;
  }

  return { state, FakePool, reset };
});

vi.mock("pg", async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  return {
    ...actual,
    Pool: pgDouble.FakePool,
    default: { ...actual.default, Pool: pgDouble.FakePool },
  };
});

beforeEach(() => {
  pgDouble.reset();
});

describe("withWorkspaceTransaction Drizzle ownership", () => {
  it("shares workspace scope across duplicate module evaluations", async () => {
    const handle = createDb("postgres://unused", { max: 1 });
    try {
      await handle.withWorkspace(WORKSPACE_ID, async () => {
        vi.resetModules();
        const duplicateClient = await import("./client");
        expect(duplicateClient.currentWorkspaceId()).toBe(WORKSPACE_ID);
      });
    } finally {
      await handle.close();
    }
  });

  it("allows an inner broker operation on the workspace connection and restores the tenant context", async () => {
    const handle = createDb("postgres://unused", { max: 1 });
    try {
      await handle.withWorkspace(WORKSPACE_ID, async () => {
        await handle.withSystem(async () => {
          await handle.db.execute(sql`SELECT set_config('app.test_value', ${"broker"}, true)`);
        });
        expect(currentWorkspaceId()).toBe(WORKSPACE_ID);
        await handle.db.execute(sql`SELECT set_config('app.test_value', ${"tenant"}, true)`);
      });
    } finally {
      await handle.close();
    }
    expect(pgDouble.state.releases).toEqual([undefined]);
    expect(pgDouble.state.value).toBe("tenant");
  });

  it("uses one outer transaction and a savepoint for a nested repository transaction", async () => {
    const handle = createDb("postgres://unused");
    try {
      await handle.withWorkspaceTransaction(WORKSPACE_ID, async () => {
        expect(currentWorkspaceId()).toBe(WORKSPACE_ID);
        await handle.db.execute(sql`SELECT set_config('app.test_value', ${"outer"}, true)`);
        await handle.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.test_value', ${"nested"}, true)`);
        });
        expect(currentWorkspaceId()).toBe(WORKSPACE_ID);
      });
    } finally {
      await handle.close();
    }

    expect(pgDouble.state.value).toBe("nested");
    expect(pgDouble.state.committedValue).toBe("nested");
    expect(pgDouble.state.commands).toEqual([
      { text: "begin", params: [] },
      { text: "select set_config('app.workspace_id', $1, true)", params: [WORKSPACE_ID] },
      { text: "select set_config('app.test_value', $1, true)", params: ["outer"] },
      { text: "savepoint sp1", params: [] },
      { text: "select set_config('app.test_value', $1, true)", params: ["nested"] },
      { text: "release savepoint sp1", params: [] },
      { text: "commit", params: [] },
      { text: "reset app.workspace_id", params: [] },
    ]);
    expect(pgDouble.state.releases).toEqual([undefined]);
  });

  it("rolls back outer and nested mutations when the operation fails", async () => {
    const handle = createDb("postgres://unused");
    try {
      await expect(handle.withWorkspaceTransaction(WORKSPACE_ID, async () => {
        await handle.db.execute(sql`SELECT set_config('app.test_value', ${"outer"}, true)`);
        await handle.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.test_value', ${"nested"}, true)`);
        });
        throw new Error("audit unavailable");
      })).rejects.toThrow("audit unavailable");
    } finally {
      await handle.close();
    }

    expect(pgDouble.state.value).toBe("initial");
    expect(pgDouble.state.committedValue).toBeUndefined();
    expect(pgDouble.state.commands).toEqual([
      { text: "begin", params: [] },
      { text: "select set_config('app.workspace_id', $1, true)", params: [WORKSPACE_ID] },
      { text: "select set_config('app.test_value', $1, true)", params: ["outer"] },
      { text: "savepoint sp1", params: [] },
      { text: "select set_config('app.test_value', $1, true)", params: ["nested"] },
      { text: "release savepoint sp1", params: [] },
      { text: "rollback", params: [] },
      { text: "reset app.workspace_id", params: [] },
    ]);
    expect(pgDouble.state.releases).toHaveLength(1);
  });

  it("publishes the transaction handle when a tenant transaction is nested in a workspace scope", async () => {
    const handle = createDb("postgres://unused");
    try {
      await handle.withWorkspace(WORKSPACE_ID, async () => {
        await handle.withWorkspaceTransaction(WORKSPACE_ID, async () => {
          await handle.db.transaction(async (tx) => {
            await tx.execute(sql`SELECT set_config('app.test_value', ${"nested-scope"}, true)`);
          });
        });
      });
    } finally {
      await handle.close();
    }

    expect(pgDouble.state.value).toBe("nested-scope");
    expect(pgDouble.state.committedValue).toBe("nested-scope");
    expect(pgDouble.state.commands).toEqual([
      { text: "select set_config('app.workspace_id', $1, false)", params: [WORKSPACE_ID] },
      { text: "begin", params: [] },
      { text: "select set_config('app.workspace_id', $1, true)", params: [WORKSPACE_ID] },
      { text: "savepoint sp1", params: [] },
      { text: "select set_config('app.test_value', $1, true)", params: ["nested-scope"] },
      { text: "release savepoint sp1", params: [] },
      { text: "commit", params: [] },
      { text: "reset app.workspace_id", params: [] },
    ]);
    expect(pgDouble.state.releases).toEqual([undefined]);
  });

  it("serializes concurrent queries issued inside one workspace scope", async () => {
    const handle = createDb("postgres://unused");
    try {
      await handle.withWorkspace(WORKSPACE_ID, async () => {
        await Promise.all([
          handle.db.execute(sql`SELECT 1`),
          handle.db.execute(sql`SELECT 2`),
          handle.db.execute(sql`SELECT 3`),
        ]);
      });
    } finally {
      await handle.close();
    }
    expect(pgDouble.state.maxActive).toBe(1);
  });
});
