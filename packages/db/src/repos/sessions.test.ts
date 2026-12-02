import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../client";
import { createSession, SessionConflictError, SessionLimitError, SessionValidationError } from "./sessions";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NEURO_ENGINE = "chrome";

function sessionInput(overrides: {
  purpose?: string;
  engine?: string | null;
  projectId?: string | null;
  profilePath?: string;
  volumeEncrypted?: boolean;
  maxSessions?: number;
} = {}) {
  return {
    purpose: "neuro",
    engine: NEURO_ENGINE,
    projectId: PROJECT_ID,
    profilePath: "C:/profiles/neuro-chrome",
    volumeEncrypted: true,
    maxSessions: 3,
    ...overrides,
  };
}

function database(results: unknown[][] = []) {
  let index = 0;
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const finish = () => Promise.resolve(results[index++] ?? []);
  chain.select = vi.fn(() => chain);
  chain.from = vi.fn(() => chain);
  chain.where = vi.fn(() => chain);
  chain.limit = vi.fn(() => finish());
  chain.insert = vi.fn(() => chain);
  chain.values = vi.fn(() => chain);
  chain.returning = vi.fn(() => finish());
  return {
    db: chain as unknown as Database,
    calls: chain,
  };
}

/** Аргументы последнего `.values(...)` — то, что реально ушло в INSERT. */
function insertedValues(
  calls: Record<string, ReturnType<typeof vi.fn> | undefined>,
): Record<string, unknown> {
  const last = calls.values?.mock.lastCall?.[0] as Record<string, unknown> | undefined;
  return last ?? {};
}

beforeEach(() => vi.clearAllMocks());

describe("createSession (§13.2)", () => {
  it("создаёт нейро-сессию с движком и профилем", async () => {
    const created = {
      id: "session-1",
      purpose: "neuro",
      engine: NEURO_ENGINE,
      projectId: PROJECT_ID,
      profilePath: "C:/profiles/neuro-chrome",
      status: "unknown",
      lastSuccessAt: null,
      lastError: null,
      volumeEncrypted: true,
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    };
    const fake = database([[], [], [created]]);
    const row = await createSession(fake.db, sessionInput());

    expect(fake.calls.insert).toHaveBeenCalledTimes(1);
    expect(fake.calls.returning).toHaveBeenCalledTimes(1);
    expect(row).toEqual(created);
    const values = insertedValues(fake.calls);
    expect(values.purpose).toBe("neuro");
    expect(values.engine).toBe(NEURO_ENGINE);
    expect(values.projectId).toBe(PROJECT_ID);
    expect(values.profilePath).toBe("C:/profiles/neuro-chrome");
    expect(values.volumeEncrypted).toBe(true);
    expect(values.createdAt).toBeInstanceOf(Date);
  });

  it("сохраняет wordstat-сессию без движка и проекта", async () => {
    const created = { id: "session-2", purpose: "wordstat", engine: null, projectId: null };
    const fake = database([[], [], [created]]);
    const row = await createSession(
      fake.db,
      sessionInput({ purpose: "wordstat", engine: null, projectId: null }),
    );
    expect(row.id).toBe("session-2");
    const values = insertedValues(fake.calls);
    expect(values.engine).toBeNull();
    expect(values.projectId).toBeNull();
  });

  it("отклоняет недопустимый purpose", async () => {
    const fake = database([]);
    await expect(createSession(fake.db, sessionInput({ purpose: "unknown" }))).rejects.toThrow(
      SessionValidationError,
    );
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("требует engine для neuro", async () => {
    const fake = database([]);
    await expect(createSession(fake.db, sessionInput({ purpose: "neuro", engine: null }))).rejects.toThrow(
      SessionValidationError,
    );
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("запрещает engine для wordstat", async () => {
    const fake = database([]);
    await expect(
      createSession(fake.db, sessionInput({ purpose: "wordstat", engine: NEURO_ENGINE })),
    ).rejects.toThrow(SessionValidationError);
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("требует непустой profilePath", async () => {
    const fake = database([]);
    await expect(createSession(fake.db, sessionInput({ profilePath: "   " }))).rejects.toThrow(
      SessionValidationError,
    );
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("отклоняет при достижении лимита сессий", async () => {
    const existing = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];
    const fake = database([existing]);
    await expect(createSession(fake.db, sessionInput({ maxSessions: 3 }))).rejects.toThrow(SessionLimitError);
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("отклоняет дубликат purpose+engine+projectId", async () => {
    const existing = [{ id: "s1", purpose: "neuro", engine: NEURO_ENGINE, projectId: PROJECT_ID }];
    const fake = database([[], existing]);
    await expect(createSession(fake.db, sessionInput())).rejects.toThrow(SessionConflictError);
    expect(fake.calls.insert).not.toHaveBeenCalled();
  });

  it("брасывает ошибку, если insert не вернул строку", async () => {
    const fake = database([[], [], []]);
    await expect(createSession(fake.db, sessionInput())).rejects.toThrow(Error);
  });
});
