import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import {
  NotFoundError,
  assertProjectAccess,
  listContentItems,
  listContentSchedules,
  listProjectAssignees,
} from "@seo/db";
import { buildEditorialCalendar } from "@/lib/editorial-calendar";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function EditorialCalendarPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { project, rows } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      const items = await listContentItems(db, actor, projectId, 500);
      const schedules = await listContentSchedules(db, actor, { projectId, includeDisabled: true, limit: 500 });
      const assignees = await listProjectAssignees(db, actor);
      const calendar = buildEditorialCalendar({
        items: items.map((item) => ({
          id: item.id,
          slug: item.slug,
          primaryUrl: item.primaryUrl,
          status: item.status,
          ownerId: item.ownerId,
          updatedAt: item.updatedAt,
        })),
        schedules: schedules.map((schedule) => ({
          id: schedule.id,
          itemId: schedule.itemId,
          kind: schedule.kind,
          status: schedule.status,
          nextRunAt: schedule.nextRunAt,
        })),
        assignees,
      });
      return { project, rows: calendar };
    });
    return (
      <>
        <Link href={`/projects/${projectId}/content` as Route} className="text-sm text-zinc-500 hover:text-zinc-700">← Контент проекта</Link>
        <h1 className="mt-2 text-xl font-semibold text-zinc-900">Редакционный календарь</h1>
        <p className="mt-1 text-sm text-zinc-600">
          {project.name}: материалы, ответственные и ближайшие запуски. Материалы без расписания явно помечены «Без срока».
        </p>
        <div className="mt-5 overflow-x-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-zinc-50 text-xs text-zinc-500">
              <tr><th className="px-3 py-2">Дата</th><th className="px-3 py-2">Материал</th><th className="px-3 py-2">Статус</th><th className="px-3 py-2">Ответственный</th><th className="px-3 py-2">План</th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((row, index) => (
                <tr key={`${row.itemId ?? row.scheduleId}:${index}`}>
                  <td className="whitespace-nowrap px-3 py-2 text-zinc-600">{row.date ?? "—"}</td>
                  <td className="px-3 py-2">
                    {row.itemId ? <Link href={`/projects/${projectId}/content/${row.itemId}` as Route} className="text-emerald-700 hover:underline">{row.title}</Link> : row.title}
                  </td>
                  <td className="px-3 py-2 text-zinc-600">{row.status}</td>
                  <td className="px-3 py-2 text-zinc-600">{row.owner}</td>
                  <td className="px-3 py-2"><span className={row.state === "Запланировано" ? "text-emerald-700" : "text-zinc-500"}>{row.state}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="p-4 text-sm text-zinc-600">Материалов и расписаний пока нет.</p>}
        </div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
