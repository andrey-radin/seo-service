import { notFound } from "next/navigation";
import { NotFoundError, assertProjectAccess, listPositionSnapshots, listSemanticPlanningRows } from "@seo/db";
import ForecastPlanner from "@/components/forecast-planner";
import { buildForecastOptions } from "@/lib/forecast-options";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ProjectForecastPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { options } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      const region = project.settings.region?.[0] ?? "213";
      const semantics = await listSemanticPlanningRows(db, { projectId, region });
      const positions = await listPositionSnapshots(db, { projectId, windowDays: 90 });
      return {
        options: buildForecastOptions({
          semantics: semantics.map((row) => ({
            phrase: row.phrase,
            shows: row.shows,
            commerciality: row.commerciality,
            competition: row.competition,
          })),
          positions,
        }),
      };
    });
    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">SEO-прогноз</h2>
        <p className="mt-1 text-sm text-muted-foreground">Диапазоны кликов, confidence и исходные допущения. Прогноз не обещает точность и не заменяет эксперимент.</p>
        <div className="mt-5"><ForecastPlanner projectId={projectId} options={options} /></div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
