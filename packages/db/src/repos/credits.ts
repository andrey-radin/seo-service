import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import { credits, creditLedger } from "../schema/index";

/**
 * Кредиты (§14): смета → атомарный резерв → списание за завершённые unit → возврат.
 * Все суммы — numeric(12,4); операции идемпотентны по (run_id, reason, unit).
 */

export class CreditsExhaustedError extends Error {
  readonly required: number;
  readonly available: number;

  constructor(required: number, available: number) {
    super(`Недостаточно кредитов: требуется ${required}, доступно ${available}`);
    this.name = "CreditsExhaustedError";
    this.required = required;
    this.available = available;
  }
}

/** Дата кредитного дня — MSK (§14, §23.7). */
export function mskDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow" }).format(now);
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export interface CreditsState {
  date: string;
  used: number;
  reserved: number;
  dailyLimit: number;
  available: number;
}

export async function getCreditsState(
  db: Database,
  userId: string,
  date: string = mskDate(),
): Promise<CreditsState | null> {
  const rows = await db
    .select()
    .from(credits)
    .where(and(eq(credits.userId, userId), eq(credits.date, date)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    date: row.date,
    used: row.used,
    reserved: row.reserved,
    dailyLimit: row.dailyLimit,
    available: round4(row.dailyLimit - row.used - row.reserved),
  };
}

export interface ReserveCreditsInput {
  userId: string;
  runId?: string | null;
  amount: number;
  dailyLimit: number;
  date?: string;
  /** Admin override снимает дневной лимит, но расход пишется в ledger. */
  override?: boolean;
}

/**
 * Атомарный резерв per-run: row-lock на строку credits, гонки защищены.
 * Вызывается внутри транзакции создания run.
 */
export async function reserveCredits(db: Database, input: ReserveCreditsInput): Promise<CreditsState> {
  const date = input.date ?? mskDate();
  const amount = round4(input.amount);
  if (amount < 0) throw new Error("Reserve amount must be non-negative");

  await db
    .insert(credits)
    .values({
      userId: input.userId,
      date,
      used: 0,
      reserved: 0,
      dailyLimit: input.dailyLimit,
    })
    .onConflictDoNothing({ target: [credits.userId, credits.date] });

  const locked = await db.execute<{ used: number; reserved: number; daily_limit: number }>(sql`
    SELECT used, reserved, daily_limit
    FROM credits
    WHERE user_id = ${input.userId} AND date = ${date}
    FOR UPDATE
  `);
  const row = locked.rows[0];
  if (!row) throw new Error("Credits row disappeared during reserve");

  const used = Number(row.used);
  const reserved = Number(row.reserved);
  const limit = Number(row.daily_limit);
  const available = round4(limit - used - reserved);

  if (!input.override && amount > available) {
    throw new CreditsExhaustedError(amount, available);
  }

  const nextReserved = round4(reserved + amount);
  await db
    .update(credits)
    .set({ reserved: nextReserved })
    .where(and(eq(credits.userId, input.userId), eq(credits.date, date)));

  if (amount > 0) {
    await db.insert(creditLedger).values({
      userId: input.userId,
      runId: input.runId ?? null,
      delta: amount,
      reason: "reserve",
    });
  }

  return {
    date,
    used,
    reserved: nextReserved,
    dailyLimit: limit,
    available: round4(limit - used - nextReserved),
  };
}

export interface SettleUnitInput {
  userId: string;
  runId: string;
  /** Резерв за unit (cost_per_unit). */
  unitCost: number;
  /** Фактическое списание (unitCost × completeness). */
  spend: number;
  date?: string;
  reason: string;
}

/** Терминал unit: reserved -= unitCost; used += spend; ledger. */
export async function settleUnitCredits(db: Database, input: SettleUnitInput): Promise<void> {
  const date = input.date ?? mskDate();
  const unitCost = round4(input.unitCost);
  const spend = round4(Math.min(input.spend, unitCost));
  const refund = round4(Math.max(0, unitCost - spend));

  await db.execute(sql`
    UPDATE credits
    SET reserved = GREATEST(0, reserved - ${unitCost}::numeric),
        used = used + ${spend}::numeric
    WHERE user_id = ${input.userId} AND date = ${date}
  `);

  if (spend > 0) {
    await db.insert(creditLedger).values({
      userId: input.userId,
      runId: input.runId,
      delta: round4(-spend),
      reason: `spend:${input.reason}`,
    });
  }
  if (refund > 0) {
    await db.insert(creditLedger).values({
      userId: input.userId,
      runId: input.runId,
      delta: refund,
      reason: `refund:${input.reason}`,
    });
  }
}

/** Полный возврат неиспользованного резерва при отмене/сбое постановки (§14). */
export async function releaseRunReserve(
  db: Database,
  input: { userId: string; runId: string; amount: number; reason: string; date?: string },
): Promise<void> {
  const date = input.date ?? mskDate();
  const amount = round4(input.amount);
  if (amount <= 0) return;
  await db.execute(sql`
    UPDATE credits
    SET reserved = GREATEST(0, reserved - ${amount}::numeric)
    WHERE user_id = ${input.userId} AND date = ${date}
  `);
  await db.insert(creditLedger).values({
    userId: input.userId,
    runId: input.runId,
    delta: amount,
    reason: `refund:${input.reason}`,
  });
}
