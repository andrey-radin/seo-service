/**
 * §26 (F6): лимит запросов на API-ключ.
 *
 * Счётчик in-memory на процесс: на одном узле этого достаточно, при нескольких
 * экземплярах лимит будет «на инстанс». Это осознанное ограничение стенда,
 * зафиксировано в docs/api-v1.md; общий счётчик потребует Redis/БД.
 */

export interface RateLimitWindow {
  /** Начало окна, unix ms. */
  windowStart: number;
  count: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Конец окна, unix ms. */
  resetAt: number;
  /** Сколько секунд ждать при 429 (минимум 1). */
  retryAfterSeconds: number;
}

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export function consumeRateLimit(
  store: Map<string, RateLimitWindow>,
  key: string,
  limit: number,
  nowMs: number,
  windowMs: number = DEFAULT_RATE_LIMIT_WINDOW_MS,
): RateLimitDecision {
  const safeLimit = Math.max(0, Math.floor(limit));
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const resetAt = windowStart + windowMs;

  const current = store.get(key);
  const count = current && current.windowStart === windowStart ? current.count + 1 : 1;
  store.set(key, { windowStart, count });

  const allowed = count <= safeLimit;
  return {
    allowed,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - count),
    resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)),
  };
}

/** Периодически выкидываем окна прошлых минут, чтобы Map не рос бесконечно. */
export function pruneRateLimitStore(
  store: Map<string, RateLimitWindow>,
  nowMs: number,
  windowMs: number = DEFAULT_RATE_LIMIT_WINDOW_MS,
): number {
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  let removed = 0;
  for (const [key, value] of store) {
    if (value.windowStart !== windowStart) {
      store.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export const RATE_LIMIT_PRUNE_THRESHOLD = 5_000;
