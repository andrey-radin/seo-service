import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { listAdminJobs } from "@seo/db";
import { QueueAdminPanel } from "@/components/queue-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §25 «Queue»: активная очередь и архив заданий. Данные — с сервера;
 * операции retry/discard — через API /api/admin/queue с записью в audit_log.
 */
export default async function AdminQueuePage() {
  const user = await requireAdmin();
  const { jobs, archive } = await withWorkspace(user.workspaceId, () =>
    listAdminJobs(getDb(), { workspaceId: user.workspaceId })
  );

  return (
    <QueueAdminPanel
      initialJobs={jobs.map((job) => ({
        ...job,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
      }))}
      initialArchive={archive.map((row) => ({
        ...row,
        archivedAt: row.archivedAt.toISOString(),
      }))}
    />
  );
}
