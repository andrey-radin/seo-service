import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../client";

/**
 * §26: общий fixed-window счётчик лимитов в PostgreSQL.
 *
 * Одна атомарная UPSERT-строка на ключ окна: несколько web-инстансов видят
 * один счётчик (в отличие от in-memory Map). Ключ хэшируется вызывающим, в
 * таблице нет секретов, токенов и IP. Просроченные окна удаляются ленивой
 * очисткой при прореживании.
 */

export const DEFAULT_DB_RATE_LIMIT_WINDOW_MS = 60_000;

export interface DbRateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Конец окна, unix ms. */
  resetAt: number;
  retryAfterSeconds: number;
  count: number;
}

export interface ConsumeDbRateLimitInput {
  /** Непрозрачный ключ: префикс + sha256 (см. hashedRateLimitKey). */
  key: string;
  limit: number;
  now?: Date;
  windowMs?: number;
}

/** Чистая функция решения по фактическому счётчику окна. */
export function rateLimitDecision(
  count: number,
  limit: number,
  nowMs: number,
  windowMs: number = DEFAULT_DB_RATE_LIMIT_WINDOW_MS,
): DbRateLimitDecision {
  const safeLimit = Math.max(0, Math.floor(limit));
  const safeCount = Math.max(0, Math.floor(count));
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const resetAt = windowStart + windowMs;
  return {
    allowed: safeCount <= safeLimit,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - safeCount),
    resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)),
    count: safeCount,
  };
}

/** Ключ счётчика без секретов и PII: префикс области + sha256 сырого значения. */
export function hashedRateLimitKey(prefix: string, raw: string): string {
  return `${prefix}:${createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 40)}`;
}

/**
 * Атомарно увеличивает счётчик окна и возвращает решение.
 * `ON CONFLICT` в одном операторе безопасен для параллельных инстансов.
 */
export async function consumeDbRateLimit(
  db: Database,
  input: ConsumeDbRateLimitInput,
): Promise<DbRateLimitDecision> {
  if (!input.key.trim() || input.key.length > 200) {
    throw new Error("Rate limit key must contain 1..200 characters");
  }
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Rate limit now is invalid");
  const windowMs = input.windowMs ?? DEFAULT_DB_RATE_LIMIT_WINDOW_MS;
  const nowMs = now.getTime();
  const windowStart = new Date(Math.floor(nowMs / windowMs) * windowMs);
  // Окно + одно запаздывающее: строка нужна для повторного чтения после границы.
  const expiresAt = new Date(windowStart.getTime() + 2 * windowMs);

  const result = await db.execute<{ count: number | string }>(sql`
    INSERT INTO rate_limit_counters AS r (key, window_start, count, expires_at)
    VALUES (${input.key}, ${windowStart}, 1, ${expiresAt})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN r.window_start = EXCLUDED.window_start THEN r.count + 1 ELSE 1 END,
      window_start = EXCLUDED.window_start,
      expires_at = EXCLUDED.expires_at
    RETURNING count
  `);
  const count = Number(result.rows[0]?.count ?? 1);
  return rateLimitDecision(Number.isFinite(count) ? count : 1, input.limit, nowMs, windowMs);
}

/** Удаляет истёкшие окна; возвращает число строк. */
export async function pruneRateLimitCounters(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const result = await db.execute(sql`DELETE FROM rate_limit_counters WHERE expires_at < ${now}`);
  return result.rowCount ?? 0;
}
