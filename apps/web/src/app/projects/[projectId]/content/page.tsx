import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { NotFoundError, assertProjectAccess, listContentItems, listContentSchedules } from "@seo/db";
import ContentList from "@/components/content-list";
import ContentSchedules from "@/components/content-schedules";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { contentItemView, contentScheduleView, publicationTargetView } from "@/lib/content-dto";
import { contentVersionInfoByItem } from "@/lib/content-titles";
import { listContentPublicationTargets } from "@/lib/content-publication-targets";
import { isDatabaseSchemaError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export default async function ProjectContentPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { project, rows, scheduleRows, targetRows, versionInfo } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      // A workspace scope checks out one pg connection; do not issue concurrent
      // queries on it (pg serializes neither PoolClient.query nor Drizzle calls).
      const rows = await listContentItems(db, actor, projectId, 100);
      const scheduleRows = await listContentSchedules(db, actor, { projectId, includeDisabled: true, limit: 100 });
      const targetRows = await listContentPublicationTargets(db, actor, projectId);
      const versionInfo = await contentVersionInfoByItem(db, rows);
      return { project, rows, scheduleRows, targetRows, versionInfo };
    });
    const items = rows.map((row) => {
      const info = versionInfo.get(row.id);
      return contentItemView(row, info?.title ?? null, info?.geoScore ?? null);
    });
    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">Контент проекта</h2>
        <p className="mt-1 text-sm text-muted-foreground">{project.name} · {project.domain}</p>
        <Link href={`/projects/${projectId}/content/calendar` as Route} className="mt-3 inline-block text-sm font-medium text-emerald-400 hover:underline">
          Редакционный календарь →
        </Link>
        <ContentList projectId={projectId} initialItems={items} />
        <ContentSchedules
          projectId={projectId}
          initialSchedules={scheduleRows.map(contentScheduleView)}
          items={items}
          targets={targetRows.map(publicationTargetView)}
        />
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    if (isDatabaseSchemaError(error)) {
      return (
        <>
          <h2 className="text-lg font-semibold text-foreground">Контент проекта</h2>
          <p className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
            Раздел контента требует обновления базы данных. Примените миграции проекта и обновите страницу.
          </p>
        </>
      );
    }
    throw error;
  }
}
