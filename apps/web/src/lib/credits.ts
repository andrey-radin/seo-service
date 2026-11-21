import { desc, eq } from "drizzle-orm";
import { credits, getCreditsState, type Database } from "@seo/db";

/**
 * Дневной лимит кредитов пользователя (§14). Источник — строка `credits`:
 * сначала сегодняшняя, затем последняя известная (лимит задаёт владелец).
 * Если строк ещё нет — `DAILY_CREDITS_LIMIT` (по умолчанию 1000) до первой
 * настройки в Admin UI.
 */

export const FALLBACK_DAILY_CREDITS = 1000;

export async function dailyCreditLimitFor(db: Database, userId: string): Promise<number> {
  const today = await getCreditsState(db, userId);
  if (today) return today.dailyLimit;

  const rows = await db
    .select({ dailyLimit: credits.dailyLimit })
    .from(credits)
    .where(eq(credits.userId, userId))
    .orderBy(desc(credits.date))
    .limit(1);
  if (rows[0]) return rows[0].dailyLimit;

  const fromEnv = Number(process.env.DAILY_CREDITS_LIMIT);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : FALLBACK_DAILY_CREDITS;
}
