import { describe, expect, it } from "vitest";
import type { Database } from "../client";
import {
  consumeDbRateLimit,
  hashedRateLimitKey,
  pruneRateLimitCounters,
  rateLimitDecision,
} from "./rate-limit";

const NOW = new Date("2026-12-18T10:00:30Z");

describe("rateLimitDecision", () => {
  it("считает остаток, границу окна и Retry-After", () => {
    const nowMs = NOW.getTime();
    expect(rateLimitDecision(3, 5, nowMs)).toEqual({
      allowed: true,
      limit: 5,
      remaining: 2,
      resetAt: Math.floor(nowMs / 60_000) * 60_000 + 60_000,
      retryAfterSeconds: 30,
      count: 3,
    });
    expect(rateLimitDecision(5, 5, nowMs)).toMatchObject({ allowed: true, remaining: 0 });
    const over = rateLimitDecision(6, 5, nowMs);
    expect(over.allowed).toBe(false);
    expect(over.remaining).toBe(0);
    expect(over.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("нулевой лимит запрещает всё, отрицательные значения не ломают", () => {
    expect(rateLimitDecision(1, 0, NOW.getTime()).allowed).toBe(false);
    expect(rateLimitDecision(-1, 10, NOW.getTime())).toMatchObject({ count: 0, remaining: 10 });
  });

  it("работает на границе окна", () => {
    const boundary = Math.floor(NOW.getTime() / 60_000) * 60_000;
    const decision = rateLimitDecision(1, 10, boundary);
    expect(decision.resetAt).toBe(boundary + 60_000);
    expect(decision.retryAfterSeconds).toBe(60);
  });
});

describe("hashedRateLimitKey", () => {
  it("не отдаёт сырое значение и стабилен", () => {
    const key = hashedRateLimitKey("api_key", "key-123");
    expect(key).toMatch(/^api_key:[0-9a-f]{40}$/);
    expect(key).toBe(hashedRateLimitKey("api_key", "key-123"));
    expect(key).not.toContain("key-123");
    expect(hashedRateLimitKey("api_key", "other")).not.toBe(key);
  });
});

describe("consumeDbRateLimit", () => {
  function fakeDb(count: number | string) {
    const calls: unknown[] = [];
    const db = {
      async execute(query: unknown) {
        calls.push(query);
        return { rows: [{ count }], rowCount: 1 };
      },
    } as unknown as Database;
    return { db, calls };
  }

  it("выполняет атомарный upsert и возвращает решение", async () => {
    const { db, calls } = fakeDb(3);
    const decision = await consumeDbRateLimit(db, { key: "api_key:abc", limit: 5, now: NOW });
    expect(decision).toMatchObject({ allowed: true, count: 3, remaining: 2, limit: 5 });
    expect(calls).toHaveLength(1);
    const chunks = (calls[0] as { queryChunks?: unknown[] }).queryChunks ?? [];
    const rendered = chunks
      .map((chunk) => {
        if (!chunk || typeof chunk !== "object" || !("value" in (chunk as Record<string, unknown>))) return "";
        const value = (chunk as { value: unknown }).value;
        return Array.isArray(value) ? value.join("") : String(value);
      })
      .join("");
    expect(rendered).toContain("rate_limit_counters");
    expect(rendered).toContain("ON CONFLICT");
  });

  it("превышение лимита запрещает запрос", async () => {
    const { db } = fakeDb(11);
    const decision = await consumeDbRateLimit(db, { key: "share:abc", limit: 10, now: NOW });
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("некорректный ключ и пустой ответ честно обрабатываются", async () => {
    const { db } = fakeDb(1);
    await expect(consumeDbRateLimit(db, { key: "  ", limit: 5 })).rejects.toThrow(/Rate limit key/);
    const { db: empty } = fakeDb(1);
    expect(await consumeDbRateLimit(empty, { key: "k", limit: 5, now: NOW })).toMatchObject({ count: 1 });
  });
});

describe("pruneRateLimitCounters", () => {
  it("удаляет истёкшие окна и возвращает счётчик", async () => {
    const db = {
      async execute() {
        return { rows: [], rowCount: 4 };
      },
    } as unknown as Database;
    expect(await pruneRateLimitCounters(db, NOW)).toBe(4);
  });
});
