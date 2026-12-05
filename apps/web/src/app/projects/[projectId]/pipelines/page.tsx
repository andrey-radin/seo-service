import { notFound } from "next/navigation";
import { NotFoundError, assertProjectAccess, listCustomPipelines } from "@seo/db";
import { listPipelines, listTools } from "@seo/tools";
import CustomPipelines from "@/components/custom-pipelines";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function ProjectPipelinesPage({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const pipelines = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      return listCustomPipelines(db, projectId);
    });
    const refs = [
      ...listTools().map((tool) => ({ id: tool.id, kind: "tool" as const, titleRu: tool.titleRu })),
      ...listPipelines().map((pipeline) => ({ id: pipeline.id, kind: "pipeline" as const, titleRu: pipeline.titleRu })),
    ];
    return (
      <>
        <h2 className="text-lg font-semibold text-zinc-900">Пользовательские сценарии</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Декларативные пайплайны из шагов реестра инструментов: dependsOn, условия
          condition, шаблоны {"{{input.*}}"}/{"{{project.*}}"}/{"{{ctx.*}}"}. Spec
          версионируется — каждый запуск использует свою замороженную версию плана.
        </p>
        <CustomPipelines
          projectId={projectId}
          initialPipelines={pipelines}
          refs={refs}
        />
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
