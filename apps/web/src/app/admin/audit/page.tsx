import { getDb, withSystem } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { listAuditLog } from "@seo/db";
import { AuditAdminPanel } from "@/components/audit-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §25 «Audit»: журнал административных действий (read-only).
 */
export default async function AdminAuditPage() {
  await requireAdmin();
  const entries = await withSystem(() => listAuditLog(getDb(), { limit: 200 }));

  return (
    <AuditAdminPanel
      initialEntries={entries.map((entry) => ({
        id: entry.id,
        userId: entry.userId,
        action: entry.action,
        target: entry.target,
        ip: entry.ip,
        meta: entry.meta,
        createdAt: entry.createdAt.toISOString(),
      }))}
    />
  );
}
