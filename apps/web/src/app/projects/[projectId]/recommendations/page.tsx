import { notFound } from "next/navigation";
import { NotFoundError } from "@seo/db";
import RecommendationsList from "@/components/recommendations-list";
import { loadGrowthPriorities } from "@/lib/growth";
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
    const priorities = await withWorkspace(user.workspaceId, () => loadGrowthPriorities(getDb(), actor, projectId));

    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">Возможности роста</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Сначала срочные задачи P1, затем запросы на местах 11–30 и остальные рекомендации.
          Просмотр и подготовка вопроса бесплатны. Для ответа в чате нужна модель.
        </p>
        <div className="mt-5">
          <RecommendationsList projectId={projectId} priorities={priorities} />
        </div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    if (isDatabaseSchemaError(error)) {
      return (
        <>
          <h2 className="text-lg font-semibold text-foreground">Рекомендации проекта</h2>
          <p className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
            Раздел рекомендаций требует обновления базы данных. Примените миграции проекта и обновите страницу.
          </p>
        </>
      );
    }
    throw error;
  }
}
