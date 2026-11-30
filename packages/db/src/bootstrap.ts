import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import type { Database } from "./client";
import {
  authAccounts,
  notificationRules,
  providerBudgets,
  users,
  workspaces,
} from "./schema/index";
import { NOTIFICATION_RULES_SEED } from "./seeds/index";

/**
 * Первый запуск (§25): регистрация закрыта, admin создаётся один раз
 * по ADMIN_EMAIL + SETUP_CODE, после чего код инвалиден.
 */

export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootstrapError";
  }
}

export async function hasAnyUser(db: Database): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).limit(1);
  return Boolean(rows[0]);
}

export interface BootstrapInput {
  email: string;
  name: string;
  password: string;
  workspaceName?: string;
  setupCode: string;
  expectedSetupCode: string | undefined;
}

export async function bootstrapAdmin(db: Database, input: BootstrapInput): Promise<{ userId: string; workspaceId: string }> {
  if (await hasAnyUser(db)) {
    throw new BootstrapError("Bootstrap already completed: registration is closed");
  }
  if (!input.expectedSetupCode) {
    throw new BootstrapError("SETUP_CODE is not configured");
  }
  if (input.setupCode !== input.expectedSetupCode) {
    throw new BootstrapError("Invalid setup code");
  }
  if (input.password.length < 12) {
    throw new BootstrapError("Password must be at least 12 characters");
  }

  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (txc) => {
    const tx = txc as unknown as Database;
    const workspaceRows = await tx
      .insert(workspaces)
      .values({ name: input.workspaceName ?? "SEO-center" })
      .returning({ id: workspaces.id });
    const workspaceId = workspaceRows[0]!.id;
    // Identity bootstrap is system-scoped, but workspace seed rows are tenant
    // data. Set the transaction-local GUC before FORCE-RLS tables are touched.
    await tx.execute(sql`SELECT set_config('app.workspace_id', ${workspaceId}, true)`);

    const userRows = await tx
      .insert(users)
      .values({
        workspaceId,
        email: input.email,
        name: input.name,
        role: "admin",
        emailVerified: true,
      })
      .returning({ id: users.id });
    const userId = userRows[0]!.id;

    await tx.insert(authAccounts).values({
      id: randomUUID(),
      userId,
      accountId: userId,
      providerId: "credential",
      password: passwordHash,
    });

    await seedWorkspaceDefaults(tx, workspaceId);
    return { userId, workspaceId };
  });
}

export interface ProviderBudgetSeed {
  provider: "yandex_cloud_search" | "yandex_cloud_wordstat" | "llm_go" | "embeddings";
  period: "daily" | "monthly";
  limitAmount: number;
  currency: "RUB" | "USD";
  hardStop: boolean;
}

export function defaultProviderBudgets(llmMonthlyBudgetUsd: number): ProviderBudgetSeed[] {
  return [
    {
      provider: "llm_go",
      period: "monthly",
      limitAmount: llmMonthlyBudgetUsd,
      currency: "USD",
      hardStop: true,
    },
  ];
}

/** Полная матрица уведомлений + политика LLM + бюджеты при создании workspace. */
export async function seedWorkspaceDefaults(
  db: Database,
  workspaceId: string,
  budgets: readonly ProviderBudgetSeed[] = defaultProviderBudgets(10),
): Promise<void> {
  await db
    .insert(notificationRules)
    .values(
      NOTIFICATION_RULES_SEED.map((rule) => ({
        workspaceId,
        kind: rule.kind,
        dedupWindowMinutes: rule.dedupWindowMinutes,
        severity: rule.severity,
        actionRequired: rule.actionRequired,
        enabled: true,
      })),
    )
    .onConflictDoNothing();

  for (const budget of budgets) {
    const resetAt =
      budget.period === "monthly"
        ? new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1, 0, 5)
        : new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db
      .insert(providerBudgets)
      .values({
        workspaceId,
        provider: budget.provider,
        period: budget.period,
        limitAmount: budget.limitAmount,
        currency: budget.currency,
        hardStop: budget.hardStop,
        resetAt,
      })
      .onConflictDoNothing();
  }
}

export async function findUserByEmail(db: Database, email: string) {
  const rows = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()))
    .limit(1);
  return rows[0] ?? null;
}
