import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import {
  listCreditsByWorkspace,
  listCreditLedger,
  listToolCosts,
  mskDate,
} from "@seo/db";
import { CreditsAdminPanel } from "@/components/credits-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §25 «Credits»: дневные лимиты, остатки и история операций.
 * Данные — с сервера; изменение лимита — через API /api/admin/credits
 * с записью в audit_log.
 */
export default async function AdminCreditsPage() {
  const user = await requireAdmin();
  const today = mskDate();
  const [credits, ledger, costs] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const credits = await listCreditsByWorkspace(db, user.workspaceId, today);
    const ledger = await listCreditLedger(db, { limit: 200 });
    const costs = await listToolCosts(db);
    return [credits, ledger, costs] as const;
  });

  return (
    <CreditsAdminPanel
      date={today}
      initialCredits={credits.map((row) => ({
        userId: row.userId,
        email: row.email,
        name: row.name,
        role: row.role,
        blockedAt: row.blockedAt ? row.blockedAt.toISOString() : null,
        today: row.today,
        fallbackLimit: row.fallbackLimit,
      }))}
      initialLedger={ledger.map((row) => ({
        id: row.id,
        userId: row.userId,
        runId: row.runId,
        delta: row.delta,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      }))}
      costs={costs.map((row) => ({
        toolId: row.toolId,
        creditsPerUnit: row.creditsPerUnit,
        unit: row.unit,
      }))}
    />
  );
}
