import { notFound } from "next/navigation";
import { NotFoundError, listStrategyRecommendations } from "@seo/db";
import RecommendationsList from "@/components/recommendations-list";
import { recommendationView } from "@/lib/recommendations-dto";
import { isDatabaseSchemaError } from "@/lib/db-errors";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ProjectRecommendationsPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { rows } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const rows = await listStrategyRecommendations(db, actor, {
        workspaceId: user.workspaceId,
        projectId,
        limit: 100,
      });
      return { rows };
    });

    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">Рекомендации проекта</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Read-only приоритеты из сохранённого evidence. Страница не публикует контент и не тратит credits.
        </p>
        <div className="mt-5">
          <RecommendationsList projectId={projectId} recommendations={rows.map(recommendationView)} />
        </div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    if (isDatabaseSchemaError(error)) {
      return (
        <>
          <h2 className="text-lg font-semibold text-foreground">Рекомендации проекта</h2>
          <p className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
            Раздел рекомендаций требует обновления базы данных. Примените миграции проекта и обновите страницу.
          </p>
        </>
      );
    }
    throw error;
  }
}
