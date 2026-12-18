import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../client";
import { credits, creditLedger, toolCosts, users } from "../schema/index";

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
  if (unitCost === 0) return;

  const lockedRun = await db.execute<{ id: string }>(sql`
    SELECT id FROM runs WHERE id = ${input.runId} FOR UPDATE
  `);
  if (!lockedRun.rows[0]) throw new Error("Owning run not found");

  const locked = await db.execute<{ reserved: number }>(sql`
    SELECT reserved FROM credits
    WHERE user_id = ${input.userId} AND date = ${date}
    FOR UPDATE
  `);
  const creditRow = locked.rows[0];
  if (!creditRow) throw new Error("Credits state not found");
  if (Number(creditRow.reserved) + 0.00001 < unitCost) {
    throw new Error("Insufficient reserved credits for unit settlement");
  }

  const updatedRun = await db.execute<{ id: string }>(sql`
    UPDATE runs
    SET credits_reserved = credits_reserved - ${unitCost}::numeric,
        credits_used = credits_used + ${spend}::numeric
    WHERE id = ${input.runId} AND credits_reserved >= ${unitCost}::numeric
    RETURNING id
  `);
  if (!updatedRun.rows[0]) throw new Error("Run reserve does not cover unit settlement");

  await db.execute(sql`
    UPDATE credits
    SET reserved = reserved - ${unitCost}::numeric,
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

  const lockedRun = await db.execute<{ credits_reserved: number }>(sql`
    SELECT credits_reserved FROM runs WHERE id = ${input.runId} FOR UPDATE
  `);
  const runRow = lockedRun.rows[0];
  if (!runRow) throw new Error("Owning run not found");
  if (Number(runRow.credits_reserved) + 0.00001 < amount) {
    throw new Error("Run reserve does not cover requested release");
  }

  const locked = await db.execute<{ reserved: number }>(sql`
    SELECT reserved FROM credits
    WHERE user_id = ${input.userId} AND date = ${date}
    FOR UPDATE
  `);
  const creditRow = locked.rows[0];
  if (!creditRow) throw new Error("Credits state not found");
  if (Number(creditRow.reserved) + 0.00001 < amount) {
    throw new Error("Credits reserve does not cover requested release");
  }

  await db.execute(sql`
    UPDATE credits SET reserved = reserved - ${amount}::numeric
    WHERE user_id = ${input.userId} AND date = ${date}
  `);
  await db.execute(sql`
    UPDATE runs SET credits_reserved = credits_reserved - ${amount}::numeric
    WHERE id = ${input.runId}
  `);
  await db.insert(creditLedger).values({
    userId: input.userId,
    runId: input.runId,
    delta: amount,
    reason: `refund:${input.reason}`,
  });
}

/**
 * Админ (§14, §25 «Credits»): дневной лимит пользователя на конкретную дату.
 * Строки credits нет — создаём (лимит = значение владельца), есть — обновляем.
 * Операция пишется в ledger? Нет: лимит не расход, журнал ведёт Action UI.
 */
export async function setUserDailyLimit(
  db: Database,
  input: { userId: string; date: string; dailyLimit: number },
): Promise<void> {
  const limit = round4(input.dailyLimit);
  if (limit < 0) throw new Error("Daily limit must be non-negative");
  await db
    .insert(credits)
    .values({ userId: input.userId, date: input.date, used: 0, reserved: 0, dailyLimit: limit })
    .onConflictDoUpdate({
      target: [credits.userId, credits.date],
      set: { dailyLimit: limit },
    });
}

export interface AdminCreditRow {
  userId: string;
  email: string;
  name: string;
  role: string;
  blockedAt: Date | null;
  today: {
    used: number;
    reserved: number;
    dailyLimit: number;
    available: number;
  } | null;
  /** Последняя известная dailyLimit (для показа, если на дату нет строки). */
  fallbackLimit: number;
}

/**
 * Админ (§25 «Credits»): состояние кредитов всех пользователей workspace
 * на дату `date`. Показываем честно: у кого нет строки на дату — `today: null`,
 * лимит — fallback из последней известной строки.
 */
export async function listCreditsByWorkspace(
  db: Database,
  workspaceId: string,
  date: string,
): Promise<AdminCreditRow[]> {
  const userRows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      blockedAt: users.blockedAt,
    })
    .from(users)
    .where(eq(users.workspaceId, workspaceId))
    .orderBy(users.createdAt);

  const creditRows = await db
    .select()
    .from(credits)
    .where(eq(credits.date, date));
  const byUser = new Map<string, (typeof creditRows)[number][]>();
  for (const row of creditRows) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }

  return userRows.map((user) => {
    const rowsForDate = byUser.get(user.id)?.filter((row) => row.date === date) ?? [];
    const todayRow = rowsForDate[0];
    const allRows = byUser.get(user.id) ?? [];
    const lastLimit = allRows.length
      ? allRows.reduce((latest, row) => (row.date > latest.date ? row : latest)).dailyLimit
      : null;

    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      blockedAt: user.blockedAt,
      today: todayRow
        ? {
            used: todayRow.used,
            reserved: todayRow.reserved,
            dailyLimit: todayRow.dailyLimit,
            available: round4(todayRow.dailyLimit - todayRow.used - todayRow.reserved),
          }
        : null,
      fallbackLimit: lastLimit ?? 0,
    };
  });
}

/** Операции ledger пользователя (или всех workspace) с разбивкой по дате. */
export async function listCreditLedger(
  db: Database,
  options: { userId?: string; limit?: number } = {},
): Promise<Array<{ id: string; userId: string; runId: string | null; delta: number; reason: string; createdAt: Date }>> {
  const limit = Math.min(options.limit ?? 100, 500);
  const query = db
    .select({
      id: creditLedger.id,
      userId: creditLedger.userId,
      runId: creditLedger.runId,
      delta: creditLedger.delta,
      reason: creditLedger.reason,
      createdAt: creditLedger.createdAt,
    })
    .from(creditLedger)
    .limit(limit);
  const rows = options.userId
    ? await query.where(eq(creditLedger.userId, options.userId))
    : await query;
  return rows.map((row) => ({ ...row, delta: row.delta }));
}

/** Прайс единиц инструментов (§25 «Credits»): сколько стоит единица каждого инструмента. */
export async function listToolCosts(
  db: Database,
): Promise<Array<{ toolId: string; creditsPerUnit: number; unit: string }>> {
  const rows = await db.select().from(toolCosts).orderBy(toolCosts.toolId);
  return rows.map((row) => ({
    toolId: row.toolId,
    creditsPerUnit: row.creditsPerUnit,
    unit: row.unit,
  }));
}
