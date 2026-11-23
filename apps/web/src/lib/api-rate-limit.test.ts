import { describe, expect, it } from "vitest";
import {
  consumeRateLimit,
  pruneRateLimitStore,
  type RateLimitWindow,
} from "./api-rate-limit";

/** §26 (F6): лимит на ключ — фиксированное окно 60 секунд. */

describe("consumeRateLimit", () => {
  it("пропускает не больше лимита за окно", () => {
    const store = new Map<string, RateLimitWindow>();
    const now = 1_700_000_000_000; // начало минуты по модулю 60_000
    const first = consumeRateLimit(store, "key-1", 2, now);
    const second = consumeRateLimit(store, "key-1", 2, now + 1);
    const third = consumeRateLimit(store, "key-1", 2, now + 2);

    expect(first).toMatchObject({ allowed: true, remaining: 1, limit: 2 });
    expect(second).toMatchObject({ allowed: true, remaining: 0, limit: 2 });
    expect(third).toMatchObject({ allowed: false, remaining: 0, limit: 2 });
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("новое окно сбрасывает счётчик", () => {
    const store = new Map<string, RateLimitWindow>();
    const now = 1_700_000_000_000;
    consumeRateLimit(store, "key-1", 1, now);
    const blocked = consumeRateLimit(store, "key-1", 1, now + 1);
    expect(blocked.allowed).toBe(false);

    const nextWindow = now + 60_000;
    expect(consumeRateLimit(store, "key-1", 1, nextWindow).allowed).toBe(true);
  });

  it("ключи считаются независимо", () => {
    const store = new Map<string, RateLimitWindow>();
    const now = 1_700_000_000_000;
    expect(consumeRateLimit(store, "a", 1, now).allowed).toBe(true);
    expect(consumeRateLimit(store, "b", 1, now).allowed).toBe(true);
    expect(consumeRateLimit(store, "a", 1, now).allowed).toBe(false);
  });

  it("нулевой лимит закрывает доступ, остаток не уходит в минус", () => {
    const store = new Map<string, RateLimitWindow>();
    const decision = consumeRateLimit(store, "key-1", 0, 1_700_000_000_000);
    expect(decision.allowed).toBe(false);
    expect(decision.remaining).toBe(0);
  });

  it("resetAt — конец текущего окна, Retry-After не ноль", () => {
    const now = 1_700_000_045_000;
    const decision = consumeRateLimit(new Map(), "key-1", 1, now);
    expect(decision.resetAt).toBe(1_700_000_100_000);
    expect(decision.retryAfterSeconds).toBe(55);
  });
});

describe("pruneRateLimitStore", () => {
  it("удаляет окна прошлых минут и не трогает текущее", () => {
    const store = new Map<string, RateLimitWindow>([
      ["old", { windowStart: 0, count: 10 }],
      ["current", { windowStart: 60_000, count: 1 }],
    ]);
    const removed = pruneRateLimitStore(store, 60_500);
    expect(removed).toBe(1);
    expect(store.has("old")).toBe(false);
    expect(store.has("current")).toBe(true);
  });
});
