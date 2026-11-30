import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, currentWorkspaceId, providerBudgets, providerUsageLedger, projects, users, workspaces, type DbHandle } from "../index";
import { createDbProviderBudgetStore } from "./provider-budgets";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const reservationIds: string[] = [];

describe.skipIf(!DATABASE_URL)("durable provider budget (PostgreSQL integration)", () => {
  let handle: DbHandle;
  let workspaceId: string;
  let userId: string;
  let budgetId: string;

  beforeAll(async () => {
    workspaceId = randomUUID();
    userId = randomUUID();
    budgetId = randomUUID();
    handle = createDb(DATABASE_URL!);
    await handle.withSystem(async () => {
      await handle.db.insert(workspaces).values({ id: workspaceId, name: "Budget integration" });
      await handle.db.insert(users).values({
        id: userId,
        workspaceId,
        email: `budget-${userId}@example.test`,
        name: "Budget integration",
      });
    });
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.insert(projects).values({
        id: randomUUID(),
        workspaceId,
        ownerId: userId,
        name: "Budget integration",
        domain: `budget-${workspaceId}.example.test`,
      });
      await handle.db.insert(providerBudgets).values({
        id: budgetId,
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        limitAmount: 10,
        currency: "USD",
        resetAt: new Date(Date.UTC(2100, 0, 1)),
        hardStop: true,
      });
    });
  }, 30_000);

  afterAll(async () => {
    if (!handle) return;
    try {
      await handle.withWorkspace(workspaceId, async () => {
        if (reservationIds.length > 0) {
          await handle.db.delete(providerUsageLedger).where(inArray(providerUsageLedger.id, reservationIds));
        }
        await handle.db.delete(providerBudgets).where(eq(providerBudgets.id, budgetId));
        await handle.db.delete(projects).where(eq(projects.workspaceId, workspaceId));
      });
    } finally {
      try {
        await handle.withSystem(async () => {
          await handle.db.delete(users).where(eq(users.id, userId));
          await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        });
      } finally {
        await handle.close();
      }
    }
  });

  it("reserves atomically, settles actual usage and refunds a failed attempt", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      const store = createDbProviderBudgetStore(handle.db);
      const first = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 2,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      reservationIds.push(first.reservationId);
      const second = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 1,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 100,
      });
      reservationIds.push(second.reservationId);

      await store.settle({
        workspaceId,
        reservationId: first.reservationId,
        actualAmountUsd: 0.4,
        usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100 },
      });
      await store.refund({ workspaceId, reservationId: second.reservationId, reason: "failed attempt" });
      await store.settle({
        workspaceId,
        reservationId: first.reservationId,
        actualAmountUsd: 0.4,
        usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100 },
      });

      const [budget] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(budget?.usedAmount)).toBeCloseTo(0.4, 4);
      expect(Number(budget?.reservedAmount)).toBe(0);
    });
  });

  it("settles a request across a period boundary without releasing a new reservation", async () => {
    let oldReservationId = "";
    let newReservationId = "";
    await handle.withWorkspace(workspaceId, async () => {
      const store = createDbProviderBudgetStore(handle.db);
      const oldReservation = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 2,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      oldReservationId = oldReservation.reservationId;
      reservationIds.push(oldReservationId);
      await handle.db.update(providerBudgets).set({ resetAt: new Date(Date.now() - 1_000) })
        .where(eq(providerBudgets.id, budgetId));
      const newReservation = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 2,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      newReservationId = newReservation.reservationId;
      reservationIds.push(newReservationId);

      await store.settle({
        workspaceId,
        reservationId: oldReservationId,
        actualAmountUsd: 0.25,
        usage: { promptTokens: 50, completionTokens: 50, totalTokens: 100 },
      });
      const [budget] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(budget?.usedAmount)).toBeCloseTo(0.25, 4);
      expect(Number(budget?.reservedAmount)).toBeCloseTo(2, 4);
      await store.refund({ workspaceId, reservationId: newReservationId, reason: "cleanup" });
    });
  });

  it("carries unsettled reservations across reset and blocks new hard-stop calls", async () => {
    let firstReservationId = "";
    let secondReservationId = "";
    await handle.withWorkspace(workspaceId, async () => {
      const store = createDbProviderBudgetStore(handle.db);
      await handle.db.update(providerBudgets).set({
        usedAmount: 0,
        reservedAmount: 0,
        resetAt: new Date(Date.UTC(2100, 0, 1)),
      }).where(eq(providerBudgets.id, budgetId));
      const first = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 4,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      const second = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 4,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      firstReservationId = first.reservationId;
      secondReservationId = second.reservationId;
      reservationIds.push(firstReservationId, secondReservationId);
      await handle.db.update(providerBudgets).set({ resetAt: new Date(Date.now() - 1_000) })
        .where(eq(providerBudgets.id, budgetId));

      await store.settle({
        workspaceId,
        reservationId: firstReservationId,
        actualAmountUsd: 3,
        usage: { promptTokens: 50, completionTokens: 50, totalTokens: 100 },
      });
      const [afterFirst] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterFirst?.usedAmount)).toBeCloseTo(3, 4);
      expect(Number(afterFirst?.reservedAmount)).toBeCloseTo(4, 4);
      await expect(store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 5,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      })).rejects.toMatchObject({ code: "provider_budget_exceeded" });

      await store.settle({
        workspaceId,
        reservationId: secondReservationId,
        actualAmountUsd: 3,
        usage: { promptTokens: 50, completionTokens: 50, totalTokens: 100 },
      });
      const [afterSecond] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterSecond?.usedAmount)).toBeCloseTo(6, 4);
      expect(Number(afterSecond?.reservedAmount)).toBe(0);
    });
  });

  it("serializes two overlapping hard-stop reserves at capacity one", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.update(providerBudgets).set({
        limitAmount: 1,
        usedAmount: 0,
        reservedAmount: 0,
        resetAt: new Date(Date.UTC(2100, 0, 1)),
        hardStop: true,
      }).where(eq(providerBudgets.id, budgetId));
    });

    // Each withWorkspace call checks out its own connection. The barrier holds
    // both operations before their first reserve statement so the capacity
    // decision is genuinely concurrent and must be serialized by FOR UPDATE.
    let readyCount = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });
    const barrierTimer = setTimeout(() => releaseBarrier(), 5_000);
    const reserveConcurrently = () => handle.withWorkspace(workspaceId, async () => {
      readyCount += 1;
      if (readyCount === 2) {
        clearTimeout(barrierTimer);
        releaseBarrier();
      }
      await barrier;
      return createDbProviderBudgetStore(handle.db).reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 1,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
    });
    const results = await Promise.allSettled([
      reserveConcurrently(),
      reserveConcurrently(),
    ]).finally(() => clearTimeout(barrierTimer));

    const successes = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as { code?: unknown }] : []);
    expect(successes).toHaveLength(1);
    expect(failures).toMatchObject([{ code: "provider_budget_exceeded" }]);

    const reservation = successes[0]!;
    reservationIds.push(reservation.reservationId);
    await handle.withWorkspace(workspaceId, async () => {
      const [afterReserve] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterReserve?.usedAmount)).toBe(0);
      expect(Number(afterReserve?.reservedAmount)).toBe(1);
      const ledger = await handle.db.select().from(providerUsageLedger)
        .where(eq(providerUsageLedger.id, reservation.reservationId));
      expect(ledger).toHaveLength(1);
      expect(Number(ledger[0]?.amount)).toBe(0);
      expect(ledger[0]?.meta).toMatchObject({ workspaceId, status: "reserved", reservedAmount: 1 });
    });

    await handle.withWorkspace(workspaceId, async () => {
      const store = createDbProviderBudgetStore(handle.db);
      const settled = await store.settle({
        workspaceId,
        reservationId: reservation.reservationId,
        actualAmountUsd: 0.25,
        usage: { promptTokens: 60, completionTokens: 40, totalTokens: 100 },
      });
      expect(settled.amountUsd).toBe(0.25);
      const repeated = await store.settle({
        workspaceId,
        reservationId: reservation.reservationId,
        actualAmountUsd: 0.9,
        usage: { promptTokens: 60, completionTokens: 40, totalTokens: 100 },
      });
      expect(repeated.amountUsd).toBe(0.25);

      const [afterSettle] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterSettle?.usedAmount)).toBe(0.25);
      expect(Number(afterSettle?.reservedAmount)).toBe(0);
      const [ledger] = await handle.db.select().from(providerUsageLedger)
        .where(eq(providerUsageLedger.id, reservation.reservationId));
      expect(Number(ledger?.amount)).toBe(0.25);
      expect(Number(ledger?.units)).toBe(100);
      expect(ledger?.meta).toMatchObject({ workspaceId, status: "settled", actualAmount: 0.25 });
    });
  });

  it("preserves exact six-decimal amounts at runtime", async () => {
    await handle.withWorkspace(workspaceId, async () => {
      await handle.db.update(providerBudgets).set({
        limitAmount: 10,
        usedAmount: 0,
        reservedAmount: 0,
        resetAt: new Date(Date.UTC(2100, 0, 1)),
        hardStop: true,
      }).where(eq(providerBudgets.id, budgetId));
      const store = createDbProviderBudgetStore(handle.db);
      const reservation = await store.reserve({
        workspaceId,
        provider: "llm_go",
        period: "monthly",
        amountUsd: 0.000123,
        model: "test-model",
        promptTokens: 100,
        maxOutputTokens: 200,
      });
      reservationIds.push(reservation.reservationId);
      expect(reservation.amountUsd).toBe(0.000123);

      const [afterReserve] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterReserve?.usedAmount)).toBe(0);
      expect(Number(afterReserve?.reservedAmount)).toBe(0.000123);
      const [reservedLedger] = await handle.db.select().from(providerUsageLedger)
        .where(eq(providerUsageLedger.id, reservation.reservationId));
      expect(Number(reservedLedger?.amount)).toBe(0);
      expect(reservedLedger?.meta).toMatchObject({ status: "reserved", reservedAmount: 0.000123 });

      const settled = await store.settle({
        workspaceId,
        reservationId: reservation.reservationId,
        actualAmountUsd: 0.000123,
        usage: { promptTokens: 100, completionTokens: 23, totalTokens: 123 },
      });
      expect(settled.amountUsd).toBe(0.000123);
      const repeated = await store.settle({
        workspaceId,
        reservationId: reservation.reservationId,
        actualAmountUsd: 0.000123,
        usage: { promptTokens: 100, completionTokens: 23, totalTokens: 123 },
      });
      expect(repeated.amountUsd).toBe(0.000123);

      const [afterSettle] = await handle.db.select().from(providerBudgets).where(eq(providerBudgets.id, budgetId));
      expect(Number(afterSettle?.usedAmount)).toBe(0.000123);
      expect(Number(afterSettle?.reservedAmount)).toBe(0);
      const [settledLedger] = await handle.db.select().from(providerUsageLedger)
        .where(eq(providerUsageLedger.id, reservation.reservationId));
      expect(Number(settledLedger?.amount)).toBe(0.000123);
      expect(Number(settledLedger?.units)).toBe(123);
      expect(settledLedger?.meta).toMatchObject({ status: "settled", actualAmount: 0.000123 });
    });
  });

  it("rejects operations outside the matching workspace scope", async () => {
    expect(currentWorkspaceId()).toBeNull();
    await expect(createDbProviderBudgetStore(handle.db).reserve({
      workspaceId,
      provider: "llm_go",
      period: "monthly",
      amountUsd: 1,
      model: "test-model",
      promptTokens: 1,
      maxOutputTokens: 1,
    })).rejects.toThrow("matching workspace scope");
  });
});
