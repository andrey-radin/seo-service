import { requireUser } from "@/lib/session";
import { getDb } from "@/lib/db";
import AppShell from "@/components/app-shell";
import { runs } from "@seo/db";
import { desc, eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

/** История запусков (§7): последние прогоны текущего пользователя. */
export default async function RunsPage() {
  const user = await requireUser();

  const rows = await getDb()
    .select({
      id: runs.id,
      toolId: runs.toolId,
      kind: runs.kind,
      status: runs.status,
      createdAt: runs.createdAt,
      creditsReserved: runs.creditsReserved,
    })
    .from(runs)
    .where(eq(runs.initiatedBy, user.id))
    .orderBy(desc(runs.createdAt))
    .limit(50);

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Запуски</h1>
      <p className="mt-1 text-sm text-zinc-500">Пользователь: {user.email}</p>
      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-500">Запусков пока нет.</p>
      ) : (
        <table className="mt-6 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-200 text-zinc-500">
              <th className="py-2 pr-4">Дата</th>
              <th className="py-2 pr-4">Инструмент</th>
              <th className="py-2 pr-4">Тип</th>
              <th className="py-2">Статус</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((run) => (
              <tr key={run.id} className="border-b border-zinc-100">
                <td className="py-2 pr-4">{run.createdAt.toISOString()}</td>
                <td className="py-2 pr-4">{run.toolId ?? run.kind}</td>
                <td className="py-2 pr-4">{run.kind}</td>
                <td className="py-2">{run.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </AppShell>
  );
}
