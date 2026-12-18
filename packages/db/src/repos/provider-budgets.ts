import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { ProviderBudgetStore } from "@seo/llm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import { providerBudgets, providerUsageLedger } from "../schema/index";

/** Ошибка с machine-readable code для DurableLlmBudget. */
export class ProviderBudgetError extends Error {
  constructor(readonly code: "provider_budget_exceeded" | "provider_budget_exhausted", message: string) {
    super(message);
    this.name = "ProviderBudgetError";
  }
}

function scope(workspaceId: string): void {
  if (currentWorkspaceId() !== workspaceId) throw new Error("Provider budget operation requires matching workspace scope");
}

function nextReset(period: "daily" | "monthly", now: Date): Date {
  return period === "monthly"
    ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/**
 * Durable reserve/settle/refund поверх provider_budgets. Каждая попытка LLM
 * получает отдельную строку ledger; row lock сериализует параллельные воркеры.
 * Строки usage ledger без workspace_id связываются с tenant через meta и FK
 * бюджета, а все операции дополнительно проверяют AsyncLocalStorage scope.
 */
export function createDbProviderBudgetStore(db: Database): ProviderBudgetStore {
  return {
    async reserve(input) {
      scope(input.workspaceId);
      if (!Number.isFinite(input.amountUsd) || input.amountUsd < 0) throw new Error("Invalid LLM reservation amount");
      return db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const [budget] = await tx.select().from(providerBudgets).where(and(
          eq(providerBudgets.workspaceId, input.workspaceId),
          eq(providerBudgets.provider, input.provider),
          eq(providerBudgets.period, input.period),
        )).limit(1).for("update");
        if (!budget) throw new ProviderBudgetError("provider_budget_exhausted", "Provider budget is not configured");
        if (budget.currency !== "USD") {
          throw new ProviderBudgetError("provider_budget_exhausted", "LLM provider budget must use USD");
        }
        const now = new Date();
        if (budget.resetAt <= now) {
          // Start a new usage period without cancelling in-flight obligations.
          // Their reservations remain capacity commitments until settle/refund.
          await tx.update(providerBudgets).set({
            usedAmount: 0,
            resetAt: nextReset(input.period, now),
            updatedAt: now,
          }).where(eq(providerBudgets.id, budget.id));
          budget.usedAmount = 0;
        }
        const available = budget.limitAmount - budget.usedAmount - budget.reservedAmount;
        if (budget.hardStop && input.amountUsd > available) {
          throw new ProviderBudgetError("provider_budget_exceeded", "LLM provider budget exhausted");
        }
        const reservationId = randomUUID();
        await tx.insert(providerUsageLedger).values({
          id: reservationId,
          provider: input.provider,
          runId: input.runId ?? null,
          units: 0,
          amount: 0,
          currency: "USD",
          meta: {
            workspaceId: input.workspaceId,
            period: input.period,
            status: "reserved",
            reservedAmount: input.amountUsd,
            model: input.model,
            taskKind: input.taskKind ?? null,
            promptTokens: input.promptTokens,
            maxOutputTokens: input.maxOutputTokens,
          },
        });
        await tx.update(providerBudgets).set({
          reservedAmount: sql`${providerBudgets.reservedAmount} + ${input.amountUsd}`,
          updatedAt: now,
        }).where(eq(providerBudgets.id, budget.id));
        return { reservationId, amountUsd: input.amountUsd, currency: "USD" as const };
      });
    },

    async settle(input) {
      scope(input.workspaceId);
      if (!Number.isFinite(input.actualAmountUsd) || input.actualAmountUsd < 0) throw new Error("Invalid LLM settlement amount");
      return db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const [entry] = await tx.select().from(providerUsageLedger).where(eq(providerUsageLedger.id, input.reservationId))
          .limit(1).for("update");
        if (!entry || entry.meta.workspaceId !== input.workspaceId) {
          throw new Error("LLM reservation is missing or belongs to another workspace");
        }
        if (entry.meta.status === "settled") {
          return { amountUsd: Number(entry.amount), currency: "USD" as const };
        }
        if (entry.meta.status !== "reserved" && entry.meta.status !== "expired") {
          throw new Error("LLM reservation is not settleable");
        }
        const period = entry.meta.period === "daily" ? "daily" : "monthly";
        const [budget] = await tx.select().from(providerBudgets).where(and(
          eq(providerBudgets.workspaceId, input.workspaceId),
          eq(providerBudgets.provider, entry.provider),
          eq(providerBudgets.period, period),
        )).limit(1).for("update");
        if (!budget) throw new Error("Provider budget disappeared during settlement");
        if (budget.currency !== "USD") throw new Error("LLM provider budget must use USD");
        const now = new Date();
        const resetPeriod = budget.resetAt <= now;
        if (resetPeriod) {
          // A request may cross a period boundary. Its successful usage belongs
          // to the new period, while every outstanding reservation stays counted
          // so concurrent in-flight calls cannot silently free hard-stop capacity.
          await tx.update(providerBudgets).set({
            usedAmount: 0,
            resetAt: nextReset(period, now),
            updatedAt: now,
          }).where(eq(providerBudgets.id, budget.id));
          budget.usedAmount = 0;
        }
        const reserved = Number(entry.meta.reservedAmount ?? 0);
        const releasedReservation = entry.meta.status === "reserved" ? reserved : 0;
        await tx.update(providerBudgets).set({
          usedAmount: sql`${providerBudgets.usedAmount} + ${input.actualAmountUsd}`,
          reservedAmount: sql`greatest(0, ${providerBudgets.reservedAmount} - ${releasedReservation})`,
          updatedAt: now,
        }).where(eq(providerBudgets.id, budget.id));
        await tx.update(providerUsageLedger).set({
          amount: input.actualAmountUsd,
          units: input.usage.promptTokens + input.usage.completionTokens,
          meta: { ...entry.meta, status: "settled", actualAmount: input.actualAmountUsd },
        }).where(eq(providerUsageLedger.id, entry.id));
        return { amountUsd: input.actualAmountUsd, currency: "USD" as const };
      });
    },

    async refund(input) {
      scope(input.workspaceId);
      await db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const [entry] = await tx.select().from(providerUsageLedger).where(eq(providerUsageLedger.id, input.reservationId))
          .limit(1).for("update");
        if (!entry || entry.meta.workspaceId !== input.workspaceId) throw new Error("LLM reservation not found");
        if (entry.meta.status === "settled" || entry.meta.status === "refunded" || entry.meta.status === "expired") return;
        if (entry.meta.status !== "reserved") throw new Error("LLM reservation is not refundable");
        const period = entry.meta.period === "daily" ? "daily" : "monthly";
        const reserved = Number(entry.meta.reservedAmount ?? 0);
        await tx.update(providerBudgets).set({
          reservedAmount: sql`greatest(0, ${providerBudgets.reservedAmount} - ${reserved})`,
          updatedAt: new Date(),
        }).where(and(
          eq(providerBudgets.workspaceId, input.workspaceId),
          eq(providerBudgets.provider, entry.provider),
          eq(providerBudgets.period, period),
        ));
        await tx.update(providerUsageLedger).set({
          meta: { ...entry.meta, status: "refunded", refundReason: input.reason.slice(0, 1000) },
        }).where(eq(providerUsageLedger.id, entry.id));
      });
    },
  };
}
